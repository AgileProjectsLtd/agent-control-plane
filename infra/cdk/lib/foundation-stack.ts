// SPDX-License-Identifier: Apache-2.0
// Foundation: state, configuration storage and human identity. All state resources are
// RETAINED on stack deletion (uninstall keeps data unless explicitly purged).
import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { OUTPUTS, TABLE_NAMES, physicalTableName } from '@acp/contracts';

export type LogicalTable = (typeof TABLE_NAMES)[number];

/** Global secondary indexes used by the core services, per table. */
export const TABLE_INDEXES: Record<LogicalTable, Array<'gsi1' | 'gsi2'>> = {
  registry: ['gsi1'],
  config: ['gsi1'],
  runs: ['gsi1', 'gsi2'],
  approvals: ['gsi1', 'gsi2'],
  ledger: ['gsi1'],
  audit: ['gsi1'],
  aggregates: [],
  outbox: ['gsi1'],
};
/** Tables with TTL on the `ttl` attribute (explicitly ephemeral records only). */
export const TTL_TABLES: LogicalTable[] = ['runs', 'approvals', 'outbox'];
/** Derived data that can be recomputed: no PITR. */
export const NO_PITR: LogicalTable[] = ['aggregates'];

/** Cognito groups mapped by config/defaults/roles.md. */
export const COGNITO_GROUPS = ['acp-administrators', 'acp-ceo', 'acp-cfo', 'acp-cto', 'acp-compliance', 'acp-agent-owners', 'acp-approvers'];

export interface FoundationStackProps extends StackProps {
  installationName: string;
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
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: !NO_PITR.includes(t) },
        timeToLiveAttribute: TTL_TABLES.includes(t) ? 'ttl' : undefined,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      for (const idx of TABLE_INDEXES[t]) {
        table.addGlobalSecondaryIndex({
          indexName: idx,
          partitionKey: { name: `${idx}pk`, type: dynamodb.AttributeType.STRING },
          sortKey: { name: `${idx}sk`, type: dynamodb.AttributeType.STRING },
          projectionType: dynamodb.ProjectionType.ALL,
        });
      }
      this.tables[t] = table;
    }

    // Immutable, versioned configuration revisions. Names start with the table prefix so the
    // workload permissions boundary's explicit deny on `acp-<installation>-*` covers it.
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

    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: `acp-${name}`,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: { minLength: 12, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: true, tempPasswordValidity: Duration.days(3) },
      userInvitation: {
        emailSubject: 'Your Agent Control Plane account',
        emailBody: 'An administrator invited you to Agent Control Plane. Username: {username} Temporary password: {####}',
      },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    for (const g of COGNITO_GROUPS) {
      new cognito.CfnUserPoolGroup(this, `Group-${g}`, { userPoolId: this.userPool.userPoolId, groupName: g, description: `Agent Control Plane role group ${g}` });
    }
    this.userPoolDomain = this.userPool.addDomain('HostedUi', { cognitoDomain: { domainPrefix: `acp-${name}-${Aws.ACCOUNT_ID}` } });

    new CfnOutput(this, OUTPUTS.userPoolId, { value: this.userPool.userPoolId });
    new CfnOutput(this, OUTPUTS.cognitoDomain, { value: `${this.userPoolDomain.domainName}.auth.${Aws.REGION}.amazoncognito.com` });
    new CfnOutput(this, OUTPUTS.configBucket, { value: this.configBucket.bucketName });
  }
}
