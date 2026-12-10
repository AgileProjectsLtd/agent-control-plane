// SPDX-License-Identifier: Apache-2.0
// Foundation: state, document storage and sign-in. All state resources are
// RETAINED on stack deletion (uninstall keeps data unless explicitly purged).
import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { INDEX_NAMES, LAMBDA_ENV, LIMITS, OUTPUTS, TABLE_INDEXES, TABLE_NAMES, type TableIndex, codeEmail, invitationEmail, messagesFunctionName, physicalTableName } from '@acp/contracts';
import { MESSAGES_ENTRY } from './lambda-entries';

export type LogicalTable = (typeof TABLE_NAMES)[number];
// Global secondary indexes per table (TABLE_INDEXES, in the contracts). `gsi1` exists only where the core queries
// it. `ws` (keys `wspk`/`wssk`) lists everything one workspace holds; only the erasing of a deleted workspace reads
// it. Deployed names come from INDEX_NAMES: DynamoDB needs three characters, so `ws` is the index `workspace`.
export { TABLE_INDEXES };

/** Erasing a workspace needs only the keys of its items, so `ws` projects nothing else. */
const PROJECTION: Record<TableIndex, dynamodb.ProjectionType> = { gsi1: dynamodb.ProjectionType.ALL, ws: dynamodb.ProjectionType.KEYS_ONLY };

/** Adds the indexes of one logical table. */
export function addTableIndexes(table: dynamodb.Table, indexes: readonly TableIndex[]): void {
  for (const idx of indexes) {
    table.addGlobalSecondaryIndex({
      indexName: INDEX_NAMES[idx],
      partitionKey: { name: `${idx}pk`, type: dynamodb.AttributeType.STRING },
      sortKey: { name: `${idx}sk`, type: dynamodb.AttributeType.STRING },
      projectionType: PROJECTION[idx],
    });
  }
}

export type MfaMode = 'optional' | 'required';
export const MFA_MODES: MfaMode[] = ['optional', 'required'];

export interface FoundationStackProps extends StackProps {
  installationName: string;
  /** Second factor (authenticator app only, never SMS). `optional`: each person may turn it on. Default `optional`. */
  mfa?: MfaMode;
  /**
   * Where the console is, when that is known before it is built (a custom domain). Every email then links to it.
   * Without it the invitation still gets its "Sign in" button: the API tells Cognito the address when it invites
   * someone, and the function that writes the email puts it in.
   */
  consoleAddress?: string;
  /** Directory of built function bundles (dist/lambdas). */
  lambdaDir: string;
  /** How long the email function's one-line error log is kept. Default 30 days. */
  logRetentionDays?: number;
  /**
   * Send invitation and password emails from this address through Amazon SES instead of the Cognito built-in sender.
   * The address (or its domain) must already be a verified SES identity in `sesRegion`, out of the SES sandbox.
   */
  sesFromEmail?: string;
  /** Region of the SES identity; needed when the stack's own region is not known at synthesis. */
  sesRegion?: string;
}

export class FoundationStack extends Stack {
  readonly tables: Record<LogicalTable, dynamodb.Table>;
  readonly configBucket: s3.Bucket;
  readonly userPool: cognito.UserPool;
  readonly userPoolDomain: cognito.UserPoolDomain;
  readonly messagesFunction: lambda.Function;

  constructor(scope: Construct, id: string, props: FoundationStackProps) {
    super(scope, id, props);
    const name = props.installationName;

    this.tables = {} as Record<LogicalTable, dynamodb.Table>;
    for (const t of TABLE_NAMES) {
      const table = new dynamodb.Table(this, `Table-${t}`, {
        tableName: physicalTableName(name, t),
        partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        encryption: dynamodb.TableEncryption.AWS_MANAGED,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        removalPolicy: RemovalPolicy.RETAIN,
      });
      addTableIndexes(table, TABLE_INDEXES[t]);
      this.tables[t] = table;
    }

    // Immutable, versioned document revisions, one key prefix per workspace (workspaces/...).
    this.configBucket = new s3.Bucket(this, 'ConfigBucket', {
      bucketName: `acp-${name}-config-${Aws.ACCOUNT_ID}-${Aws.REGION}`,
      versioned: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // Enforce conditional (create-only) writes: revisions can never be overwritten in place.
    this.configBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyNonConditionalWrites',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:PutObject'],
        resources: [this.configBucket.arnForObjects('*')],
        conditions: { Null: { 's3:if-none-match': 'true' } },
      }),
    );

    // Nobody can make their own account: self sign-up is off, so a stranger who finds the sign-in page can do
    // nothing with it. An account is made for the administrator named at install and for each person an
    // administrator invites; Cognito emails them a temporary password, which they must change at first sign-in.
    // The pool holds sign-in only: who holds which role is the product's own data (no groups here).
    //
    // The emails. Cognito sends them; the product itself sends nothing. Just before it sends one, Cognito asks the
    // function below for the words, handing it the placeholders it will fill in (the address, the temporary
    // password or code). The function has no permission to anything: its role can write its own log and nothing
    // else. If it fails, Cognito sends the templates stored on the pool, which are the same words without the
    // "Sign in" button (unless the console's address was known when the pool was made).
    const messagesDir = join(props.lambdaDir, MESSAGES_ENTRY.name);
    if (!existsSync(join(messagesDir, 'index.mjs'))) throw new Error(`missing Lambda bundle ${messagesDir}; run pnpm build:lambdas`);
    const messagesName = messagesFunctionName(name);
    const retention = (Object.values(logs.RetentionDays) as number[]).includes(props.logRetentionDays ?? 30) ? ((props.logRetentionDays ?? 30) as logs.RetentionDays) : logs.RetentionDays.ONE_MONTH;
    this.messagesFunction = new lambda.Function(this, 'Fn-messages', {
      functionName: messagesName,
      description: MESSAGES_ENTRY.description,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(messagesDir),
      memorySize: 256,
      // Cognito waits five seconds for the words and then gives up on the email.
      timeout: Duration.seconds(5),
      logGroup: new logs.LogGroup(this, 'Logs-messages', { logGroupName: `/aws/lambda/${messagesName}`, retention, removalPolicy: RemovalPolicy.DESTROY }),
      environment: props.consoleAddress ? { [LAMBDA_ENV.consoleAddress]: props.consoleAddress } : {},
    });
    const stored = {
      invitation: invitationEmail({ username: '{username}', password: '{####}', days: LIMITS.temporaryPasswordDays, consoleAddress: props.consoleAddress }),
      code: codeEmail({ code: '{####}', purpose: 'verify', consoleAddress: props.consoleAddress }),
    };
    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: `acp-${name}`,
      // The plan that includes Cognito's newer sign-in pages, which can carry the product's colours. It is the
      // plan AWS gives a new user pool anyway; it is priced by people who sign in in a month, with a free allowance.
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      lambdaTriggers: { customMessage: this.messagesFunction },
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      // Cognito requires both placeholders in the invitation.
      userInvitation: { emailSubject: stored.invitation.subject, emailBody: stored.invitation.html },
      // Used for the code that resets a forgotten password.
      userVerification: { emailStyle: cognito.VerificationEmailStyle.CODE, emailSubject: stored.code.subject, emailBody: stored.code.html },
      mfa: props.mfa === 'required' ? cognito.Mfa.REQUIRED : cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: { minLength: 12, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false, tempPasswordValidity: Duration.days(LIMITS.temporaryPasswordDays) },
      // Default: the Cognito built-in sender, which costs nothing but sends only a small number of emails a day
      // for the whole pool (about 50; see the Cognito quotas). That covers invitations and password resets for a
      // small organisation; set `sesFromEmail` to send more, or from your own address.
      email: props.sesFromEmail ? cognito.UserPoolEmail.withSES({ fromEmail: props.sesFromEmail, sesRegion: props.sesRegion }) : undefined,
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // Cognito's sign-in pages, in their newer form, which the console stack gives the product's colours. With self
    // sign-up off they offer sign-in and password reset, and no way to register.
    this.userPoolDomain = this.userPool.addDomain('HostedUi', {
      cognitoDomain: { domainPrefix: `acp-${name}-${Aws.ACCOUNT_ID}` },
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });

    new CfnOutput(this, OUTPUTS.userPoolId, { value: this.userPool.userPoolId });
    new CfnOutput(this, OUTPUTS.cognitoDomain, { value: `${this.userPoolDomain.domainName}.auth.${Aws.REGION}.amazoncognito.com` });
    new CfnOutput(this, OUTPUTS.configBucket, { value: this.configBucket.bucketName });
  }
}
