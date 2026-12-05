// SPDX-License-Identifier: Apache-2.0
// Foundation: state, document storage and sign-in. All state resources are
// RETAINED on stack deletion (uninstall keeps data unless explicitly purged).
import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { INDEX_NAMES, LIMITS, OUTPUTS, TABLE_NAMES, physicalTableName } from '@acp/contracts';

export type LogicalTable = (typeof TABLE_NAMES)[number];
export type TableIndex = keyof typeof INDEX_NAMES;

/**
 * Global secondary indexes per table, by the name the core uses. `gsi1` exists only where the core queries it.
 * `ws` (keys `wspk`/`wssk`) lists everything one workspace holds; only the erasing of a deleted workspace reads it.
 * Deployed names come from INDEX_NAMES: DynamoDB needs three characters, so `ws` is the index `workspace`.
 */
export const TABLE_INDEXES: Record<LogicalTable, TableIndex[]> = {
  registry: ['gsi1', 'ws'],
  config: ['ws'],
  ledger: ['gsi1', 'ws'],
  audit: ['gsi1', 'ws'],
};

/** Erasing a workspace needs only the keys of its items, so `ws` projects nothing else. */
const PROJECTION: Record<TableIndex, dynamodb.ProjectionType> = { gsi1: dynamodb.ProjectionType.ALL, ws: dynamodb.ProjectionType.KEYS_ONLY };

/** Adds the indexes of one logical table (shared with the demo stack). */
export function addTableIndexes(table: dynamodb.Table, indexes: TableIndex[]): void {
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
   * Where the console is, when that is known before it is built (a custom domain). The invitation email names it;
   * without it the email says to ask the person who sent the invitation.
   */
  consoleAddress?: string;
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
    const where = props.consoleAddress ? `Sign in at ${props.consoleAddress}` : 'The person who invited you has the address to sign in at';
    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: `acp-${name}`,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      userInvitation: {
        emailSubject: 'You have been invited to your organisation\'s AI register',
        // Cognito requires both placeholders. The email is sent by Cognito; the product itself sends nothing.
        emailBody: `You have been invited to your organisation's AI register (Agent Control Plane). ${where}.<br><br>Email address: {username}<br>Temporary password: {####}<br><br>You will be asked to choose your own password the first time. The temporary password stops working after ${LIMITS.temporaryPasswordDays} days; ask for a new invitation if it has lapsed.`,
      },
      // Used for the code that resets a forgotten password.
      userVerification: {
        emailStyle: cognito.VerificationEmailStyle.CODE,
        emailSubject: 'Your Agent Control Plane verification code',
        emailBody: 'Your Agent Control Plane verification code is {####}',
      },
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
    // Hosted sign-in pages. With self sign-up off they offer sign-in and password reset, and no way to register.
    this.userPoolDomain = this.userPool.addDomain('HostedUi', { cognitoDomain: { domainPrefix: `acp-${name}-${Aws.ACCOUNT_ID}` } });

    new CfnOutput(this, OUTPUTS.userPoolId, { value: this.userPool.userPoolId });
    new CfnOutput(this, OUTPUTS.cognitoDomain, { value: `${this.userPoolDomain.domainName}.auth.${Aws.REGION}.amazoncognito.com` });
    new CfnOutput(this, OUTPUTS.configBucket, { value: this.configBucket.bucketName });
  }
}
