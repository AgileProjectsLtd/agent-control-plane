// SPDX-License-Identifier: Apache-2.0
// Application: HTTP API (JWT for humans, SigV4 for workloads and deployers), one Lambda per
// service with least-privilege grants, control queues with DLQs, schedules, the scoped IAM
// controller, the workload permissions boundary, the ops function and default seeding.
// No agent runtime, workflow engine, agent queue or code deployment capability exists here.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Aws, CfnOutput, CustomResource, Duration, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpIamAuthorizer, HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import type * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import type * as cognito from 'aws-cdk-lib/aws-cognito';
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3n from 'aws-cdk-lib/aws-s3-notifications';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as cr from 'aws-cdk-lib/custom-resources';
import type { Construct } from 'constructs';
import { LAMBDA_ENV, OUTPUTS, ROUTES, bedrockLogBucketName, opsFunctionName, secretPrefix, tablePrefix, type PermissionsBoundaryDocument, type ServiceName } from '@acp/contracts';
import { validateMarkdown } from '@acp/config';
import { boundaryPolicyName, compileBoundary } from '@acp/iam-policy-compiler';
import { LAMBDA_ENTRIES } from './lambda-entries';
import type { LogicalTable } from './foundation-stack';

export interface ApplicationStackProps extends StackProps {
  installationName: string;
  stageLabel: string;
  version: string;
  logRetentionDays: number;
  adminEmail?: string;
  tables: Record<LogicalTable, dynamodb.ITable>;
  configBucket: s3.IBucket;
  userPool: cognito.IUserPool;
  userPoolClient: cognito.IUserPoolClient;
  /** Optional app client for scripted test users; its access tokens are accepted alongside the console's. */
  automationClient?: cognito.IUserPoolClient;
  cognitoDomainPrefix: string;
  consoleUrl: string;
  consoleBucket: s3.IBucket;
  distribution: cloudfront.IDistribution;
  /** Directory containing dist/lambdas/<name>/ bundles. */
  lambdaDir: string;
  /** Path to config/defaults/permissions-boundary.md. */
  boundaryDocPath: string;
}

type Access = 'r' | 'rw';
const READ = ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:BatchGetItem', 'dynamodb:ConditionCheckItem', 'dynamodb:DescribeTable'];
const WRITE = ['dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:UpdateItem'];

/** Table access per function. Audit is append-only: writers receive PutItem only. */
export const TABLE_ACCESS: Record<string, Partial<Record<LogicalTable, Access | 'append' | 'append+r'>>> = {
  'control-api': { registry: 'rw', config: 'rw', runs: 'rw', approvals: 'rw', outbox: 'rw', ledger: 'r', aggregates: 'r', audit: 'append+r' },
  ops: { registry: 'rw', config: 'rw', runs: 'rw', approvals: 'rw', outbox: 'rw', ledger: 'rw', aggregates: 'rw', audit: 'append+r' },
  seed: { registry: 'r', config: 'rw', audit: 'append' },
  'model-permits': { registry: 'rw', config: 'r', runs: 'rw', ledger: 'rw', audit: 'append' },
  'model-usage': { registry: 'rw', config: 'r', runs: 'rw', ledger: 'rw', audit: 'append' },
  'model-permits-maintenance': { registry: 'rw', config: 'r', runs: 'rw', ledger: 'rw', audit: 'append' },
  'tool-gateway': { registry: 'rw', config: 'r', runs: 'rw', approvals: 'rw', outbox: 'rw', audit: 'append' },
  'tool-dispatch': { registry: 'r', config: 'r', runs: 'rw', approvals: 'rw', outbox: 'rw', audit: 'append' },
  'run-api': { registry: 'rw', config: 'r', runs: 'rw', ledger: 'rw', audit: 'append' },
  approvals: { registry: 'r', config: 'r', runs: 'rw', approvals: 'rw', outbox: 'rw', audit: 'append' },
  'approvals-maintenance': { registry: 'r', config: 'r', runs: 'rw', approvals: 'rw', outbox: 'rw', audit: 'append' },
  'reporting-api': { registry: 'rw', config: 'r', runs: 'r', approvals: 'r', ledger: 'r', aggregates: 'r', audit: 'append+r' },
  telemetry: { runs: 'rw' },
  'telemetry-stale': { config: 'r', runs: 'rw', ledger: 'rw' },
  aggregates: { runs: 'r', ledger: 'r', aggregates: 'rw' },
  'iam-controller': {},
};

/** Config bucket access per function (writes are create-only, enforced by bucket policy). */
const BUCKET_ACCESS: Record<string, 'r' | 'rw'> = {
  'control-api': 'rw',
  ops: 'rw',
  seed: 'rw',
  'model-permits': 'r',
  'model-usage': 'r',
  'model-permits-maintenance': 'r',
  'tool-gateway': 'r',
  'tool-dispatch': 'r',
  'run-api': 'r',
  approvals: 'r',
  'approvals-maintenance': 'r',
  'reporting-api': 'r',
  'telemetry-stale': 'r',
  aggregates: 'r',
};

const SERVICE_FUNCTION: Record<ServiceName, string> = {
  'control-api': 'control-api',
  'model-permits': 'model-permits',
  'tool-gateway': 'tool-gateway',
  'run-api': 'run-api',
  approvals: 'approvals',
  'reporting-api': 'reporting-api',
};

export function loadBoundaryDocument(path: string): PermissionsBoundaryDocument {
  const r = validateMarkdown(readFileSync(path, 'utf8'));
  if (!r.valid || r.document?.kind !== 'PermissionsBoundary') throw new Error(`invalid permissions boundary document: ${JSON.stringify(r.issues)}`);
  return r.document.data as unknown as PermissionsBoundaryDocument;
}

export class ApplicationStack extends Stack {
  readonly api: apigw.HttpApi;
  readonly functions: Record<string, lambda.Function> = {};
  readonly boundaryPolicy: iam.ManagedPolicy;

  constructor(scope: Construct, id: string, props: ApplicationStackProps) {
    super(scope, id, props);
    const name = props.installationName;
    const prefix = tablePrefix(name);
    const retention = (Object.values(logs.RetentionDays) as number[]).includes(props.logRetentionDays) ? (props.logRetentionDays as logs.RetentionDays) : logs.RetentionDays.ONE_MONTH;

    // ---------------- API ----------------
    this.api = new apigw.HttpApi(this, 'Api', {
      apiName: `acp-${name}`,
      description: 'Agent Control Plane: /api/v1 (Cognito JWT), /agent/v1 and /deploy/v1 (AWS SigV4)',
      corsPreflight: {
        allowOrigins: [props.consoleUrl],
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.PATCH, apigw.CorsHttpMethod.PUT, apigw.CorsHttpMethod.DELETE],
        allowHeaders: ['authorization', 'content-type'],
        exposeHeaders: ['x-request-id', 'content-disposition'],
        maxAge: Duration.hours(1),
      },
      createDefaultStage: true,
    });
    const stage = this.api.defaultStage!.node.defaultChild as apigw.CfnStage;
    stage.defaultRouteSettings = { throttlingBurstLimit: 200, throttlingRateLimit: 100, detailedMetricsEnabled: true };
    const accessLogs = new logs.LogGroup(this, 'ApiAccessLogs', { retention });
    stage.accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      format: JSON.stringify({ requestId: '$context.requestId', routeKey: '$context.routeKey', status: '$context.status', latency: '$context.responseLatency', caller: '$context.identity.caller', userArn: '$context.identity.userArn', error: '$context.authorizer.error' }),
    };

    // ---------------- workload permissions boundary ----------------
    const boundaryDoc = compileBoundary(
      { partition: Aws.PARTITION, accountId: Aws.ACCOUNT_ID, region: Aws.REGION, installationName: name, agentApiId: this.api.apiId, tablePrefix: prefix, secretPrefix: secretPrefix(name) },
      loadBoundaryDocument(props.boundaryDocPath),
    );
    this.boundaryPolicy = new iam.ManagedPolicy(this, 'WorkloadBoundary', {
      managedPolicyName: boundaryPolicyName(name),
      path: `/acp/${name}/`,
      description: 'Permissions boundary (ceiling) for every ACP-managed agent workload role',
      document: iam.PolicyDocument.fromJson(boundaryDoc),
    });
    const boundaryArn = `arn:${Aws.PARTITION}:iam::${Aws.ACCOUNT_ID}:policy/acp/${name}/${boundaryPolicyName(name)}`;

    // ---------------- queues ----------------
    const queue = (id: string, visibility: Duration) => {
      const dlq = new sqs.Queue(this, `${id}Dlq`, { queueName: `acp-${name}-${id.toLowerCase()}-dlq`, retentionPeriod: Duration.days(14), encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true });
      const q = new sqs.Queue(this, `${id}Queue`, {
        queueName: `acp-${name}-${id.toLowerCase()}`,
        visibilityTimeout: visibility,
        encryption: sqs.QueueEncryption.SQS_MANAGED,
        enforceSSL: true,
        deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
      });
      new cloudwatch.Alarm(this, `${id}DlqAlarm`, {
        alarmName: `acp-${name}-${id.toLowerCase()}-dlq-not-empty`,
        alarmDescription: `Messages in the ${id} dead-letter queue require operator attention`,
        metric: dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
        threshold: 0,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        evaluationPeriods: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      return q;
    };
    const approvalsQueue = queue('Approvals', Duration.seconds(180));
    const telemetryQueue = queue('Telemetry', Duration.seconds(60));

    // ---------------- Bedrock invocation logs (metadata only; ACP never calls a model) ----------------
    // The account's model invocation logging is pointed here by `pnpm ac bedrock-logging --enable` (an explicit,
    // account-wide operator step). Only Bedrock in this account and Region may write; workloads are denied the
    // bucket by the ACP-prefix deny in their boundary.
    const logBucketName = bedrockLogBucketName(name, Aws.ACCOUNT_ID, Aws.REGION);
    const logBucket = new s3.Bucket(this, 'BedrockLogBucket', {
      bucketName: logBucketName,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      lifecycleRules: [{ expiration: Duration.days(90) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    logBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AmazonBedrockLogsWrite',
        principals: [new iam.ServicePrincipal('bedrock.amazonaws.com')],
        actions: ['s3:PutObject'],
        resources: [logBucket.arnForObjects(`AWSLogs/${Aws.ACCOUNT_ID}/BedrockModelInvocationLogs/*`)],
        conditions: { StringEquals: { 'aws:SourceAccount': Aws.ACCOUNT_ID }, ArnLike: { 'aws:SourceArn': `arn:${Aws.PARTITION}:bedrock:${Aws.REGION}:${Aws.ACCOUNT_ID}:*` } },
      }),
    );

    // ---------------- functions ----------------
    const baseEnv: Record<string, string> = {
      [LAMBDA_ENV.installationName]: name,
      [LAMBDA_ENV.tablePrefix]: prefix,
      [LAMBDA_ENV.configBucket]: props.configBucket.bucketName,
      [LAMBDA_ENV.agentApiId]: this.api.apiId,
      [LAMBDA_ENV.userPoolId]: props.userPool.userPoolId,
      [LAMBDA_ENV.userPoolClientId]: props.userPoolClient.userPoolClientId,
      ...(props.automationClient ? { [LAMBDA_ENV.automationClientId]: props.automationClient.userPoolClientId } : {}),
      [LAMBDA_ENV.issuer]: `https://cognito-idp.${Aws.REGION}.amazonaws.com/${props.userPool.userPoolId}`,
      [LAMBDA_ENV.approvalsQueueUrl]: approvalsQueue.queueUrl,
      [LAMBDA_ENV.telemetryQueueUrl]: telemetryQueue.queueUrl,
      [LAMBDA_ENV.boundaryPolicyArn]: boundaryArn,
      [LAMBDA_ENV.version]: props.version,
      [LAMBDA_ENV.bedrockLogBucket]: logBucketName,
      NODE_OPTIONS: '--enable-source-maps',
    };
    const timeouts: Record<string, number> = { 'model-permits': 29, 'model-usage': 120, 'model-permits-maintenance': 120, 'tool-gateway': 29, 'tool-dispatch': 60, ops: 300, seed: 300, aggregates: 300, 'approvals-maintenance': 120, 'telemetry-stale': 120, 'iam-controller': 60 };
    const memory: Record<string, number> = { aggregates: 1024, ops: 1024, 'reporting-api': 1024 };
    const iamControllerName = `acp-${name}-iam-controller`;
    for (const e of LAMBDA_ENTRIES) {
      const dir = join(props.lambdaDir, e.name);
      if (!existsSync(join(dir, 'index.mjs'))) throw new Error(`missing Lambda bundle ${dir}; run pnpm build:lambdas`);
      const logGroup = new logs.LogGroup(this, `Logs-${e.name}`, { logGroupName: `/aws/lambda/acp-${name}-${e.name}`, retention });
      const fn = new lambda.Function(this, `Fn-${e.name}`, {
        functionName: e.name === 'ops' ? opsFunctionName(name) : `acp-${name}-${e.name}`,
        description: e.description,
        runtime: lambda.Runtime.NODEJS_24_X,
        architecture: lambda.Architecture.ARM_64,
        handler: 'index.handler',
        code: lambda.Code.fromAsset(dir),
        memorySize: memory[e.name] ?? 512,
        timeout: Duration.seconds(timeouts[e.name] ?? 29),
        logGroup,
        environment: { ...baseEnv, ...(e.name === 'iam-controller' ? {} : { [LAMBDA_ENV.iamControllerFunction]: iamControllerName }) },
        tracing: lambda.Tracing.ACTIVE,
      });
      this.functions[e.name] = fn;
      const access = TABLE_ACCESS[e.name] ?? {};
      for (const [t, mode] of Object.entries(access) as Array<[LogicalTable, string]>) {
        const table = props.tables[t];
        const resources = [table.tableArn, `${table.tableArn}/index/*`];
        const actions = mode === 'rw' ? [...READ, ...WRITE] : mode === 'r' ? READ : mode === 'append' ? ['dynamodb:PutItem'] : ['dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:GetItem'];
        fn.addToRolePolicy(new iam.PolicyStatement({ sid: `Table${t.replace(/^\w/, (c) => c.toUpperCase())}`, actions, resources }));
      }
      const b = BUCKET_ACCESS[e.name];
      if (b) {
        fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ConfigRead', actions: ['s3:GetObject', 's3:GetObjectVersion'], resources: [props.configBucket.arnForObjects('config/*')] }));
        if (b === 'rw') fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ConfigCreateOnly', actions: ['s3:PutObject'], resources: [props.configBucket.arnForObjects('config/*')] }));
      }
    }
    const f = this.functions;

    // No ACP function can invoke a model. Agents call Bedrock with their own roles, limited by IAM to approved models.
    // Reconciliation reads the delivered invocation logs; maintenance reads the logging configuration (metadata).
    logBucket.grantRead(f['model-usage']!);
    logBucket.addEventNotification(s3.EventType.OBJECT_CREATED, new s3n.LambdaDestination(f['model-usage']!), { prefix: 'AWSLogs/', suffix: '.json.gz' });
    f['model-permits-maintenance']!.addToRolePolicy(new iam.PolicyStatement({ sid: 'BedrockLoggingConfigRead', actions: ['bedrock:GetModelInvocationLoggingConfiguration'], resources: ['*'] }));
    // Model preflight is metadata-only (no inference permission).
    f['control-api']!.addToRolePolicy(new iam.PolicyStatement({ sid: 'BedrockMetadata', actions: ['bedrock:GetFoundationModel', 'bedrock:GetInferenceProfile'], resources: ['*'] }));
    // Only the tool executor holds connector credentials.
    for (const fnName of ['tool-gateway', 'tool-dispatch']) {
      f[fnName]!.addToRolePolicy(new iam.PolicyStatement({ sid: 'SesSend', actions: ['ses:SendEmail'], resources: [`arn:${Aws.PARTITION}:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:identity/*`, `arn:${Aws.PARTITION}:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:configuration-set/*`] }));
      f[fnName]!.addToRolePolicy(new iam.PolicyStatement({ sid: 'ConnectorSecrets', actions: ['secretsmanager:GetSecretValue'], resources: [`arn:${Aws.PARTITION}:secretsmanager:${Aws.REGION}:${Aws.ACCOUNT_ID}:secret:${secretPrefix(name)}*`] }));
    }
    // Deployment verification: read-only observation of externally deployed Lambda versions.
    f['control-api']!.addToRolePolicy(new iam.PolicyStatement({ sid: 'ObserveDeployments', actions: ['lambda:GetFunction'], resources: [`arn:${Aws.PARTITION}:lambda:${Aws.REGION}:${Aws.ACCOUNT_ID}:function:*`] }));
    // Cognito administration (admin invitation only).
    for (const fnName of ['control-api', 'ops', 'seed']) {
      f[fnName]!.addToRolePolicy(
        new iam.PolicyStatement({
          sid: 'UserAdministration',
          actions: ['cognito-idp:AdminGetUser', 'cognito-idp:ListUsers', 'cognito-idp:AdminCreateUser', 'cognito-idp:AdminAddUserToGroup', 'cognito-idp:AdminRemoveUserFromGroup', 'cognito-idp:AdminListGroupsForUser'],
          resources: [props.userPool.userPoolArn],
        }),
      );
    }
    // Delegation to the IAM controller.
    // The model circuit breaker (permits, reconciliation) applies an IAM deny to ACP-owned roles through the controller.
    for (const fnName of ['control-api', 'ops', 'model-permits', 'model-usage']) f['iam-controller']!.grantInvoke(f[fnName]!);

    // The IAM controller: the only IAM writer, scoped to the ACP workload role path.
    const workloadRoles = `arn:${Aws.PARTITION}:iam::${Aws.ACCOUNT_ID}:role/acp/${name}/workloads/*`;
    const ctl = f['iam-controller']!;
    ctl.addToRolePolicy(new iam.PolicyStatement({ sid: 'CreateWorkloadRolesWithBoundary', actions: ['iam:CreateRole', 'iam:PutRolePermissionsBoundary'], resources: [workloadRoles], conditions: { StringEquals: { 'iam:PermissionsBoundary': boundaryArn } } }));
    ctl.addToRolePolicy(new iam.PolicyStatement({ sid: 'ManageWorkloadRoles', actions: ['iam:PutRolePolicy', 'iam:UpdateAssumeRolePolicy', 'iam:TagRole'], resources: [workloadRoles] }));
    ctl.addToRolePolicy(new iam.PolicyStatement({ sid: 'ObserveRoles', actions: ['iam:GetRole', 'iam:GetRolePolicy', 'iam:ListRolePolicies', 'iam:ListAttachedRolePolicies', 'iam:ListRoleTags'], resources: [`arn:${Aws.PARTITION}:iam::${Aws.ACCOUNT_ID}:role/*`] }));
    ctl.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'DenyWritesOutsideWorkloadPath',
        effect: iam.Effect.DENY,
        actions: ['iam:Create*', 'iam:Put*', 'iam:Update*', 'iam:Attach*', 'iam:Detach*', 'iam:Delete*', 'iam:Tag*', 'iam:Untag*', 'iam:Add*', 'iam:Remove*', 'iam:Set*'],
        notResources: [workloadRoles],
      }),
    );
    ctl.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'DenyBoundaryRemovalAndEscalation',
        effect: iam.Effect.DENY,
        actions: ['iam:DeleteRolePermissionsBoundary', 'iam:DeleteRole', 'iam:AttachRolePolicy', 'iam:PassRole', 'iam:CreatePolicyVersion', 'iam:SetDefaultPolicyVersion', 'sts:AssumeRole'],
        resources: ['*'],
      }),
    );

    // SQS wiring: dispatcher and telemetry consumers; publishers get send only.
    f['tool-dispatch']!.addEventSource(new SqsEventSource(approvalsQueue, { batchSize: 5, reportBatchItemFailures: true }));
    f.telemetry!.addEventSource(new SqsEventSource(telemetryQueue, { batchSize: 10, reportBatchItemFailures: true }));
    for (const fnName of ['control-api', 'approvals', 'approvals-maintenance', 'tool-gateway', 'ops']) approvalsQueue.grantSendMessages(f[fnName]!);
    telemetryQueue.grantSendMessages(f['run-api']!);

    // Schedules (ACP control transactions only; never agent work).
    const schedule = (id: string, fn: lambda.IFunction, rate: Duration, input?: Record<string, unknown>) =>
      new events.Rule(this, id, {
        ruleName: `acp-${name}-${id.toLowerCase()}`,
        schedule: events.Schedule.rate(rate),
        targets: [new targets.LambdaFunction(fn, { event: input ? events.RuleTargetInput.fromObject(input) : undefined, retryAttempts: 2 })],
      });
    schedule('ApprovalMaintenance', f['approvals-maintenance']!, Duration.minutes(5));
    schedule('Aggregation', f.aggregates!, Duration.minutes(5), { days: 2 });
    schedule('StaleRuns', f['telemetry-stale']!, Duration.minutes(15));
    schedule('ModelPermitMaintenance', f['model-permits-maintenance']!, Duration.minutes(5));
    schedule('IamReconcile', f.ops!, Duration.hours(1), { action: 'reconcile-all' });

    // Function error alarms for the action plane.
    for (const fnName of ['model-permits', 'model-usage', 'tool-gateway', 'tool-dispatch', 'run-api', 'control-api']) {
      new cloudwatch.Alarm(this, `Errors-${fnName}`, {
        alarmName: `acp-${name}-${fnName}-errors`,
        metric: f[fnName]!.metricErrors({ period: Duration.minutes(5) }),
        threshold: 5,
        evaluationPeriods: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
    }

    // ---------------- routes ----------------
    const jwt = new HttpJwtAuthorizer('CognitoJwt', `https://cognito-idp.${Aws.REGION}.amazonaws.com/${props.userPool.userPoolId}`, {
      jwtAudience: [props.userPoolClient.userPoolClientId, ...(props.automationClient ? [props.automationClient.userPoolClientId] : [])],
      identitySource: ['$request.header.Authorization'],
    });
    const iamAuth = new HttpIamAuthorizer();
    const integrations: Partial<Record<ServiceName, HttpLambdaIntegration>> = {};
    for (const r of ROUTES) {
      const fnName = SERVICE_FUNCTION[r.service];
      integrations[r.service] ??= new HttpLambdaIntegration(`Integration-${r.service}`, f[fnName]!, { payloadFormatVersion: apigw.PayloadFormatVersion.VERSION_2_0 });
      this.api.addRoutes({
        path: r.path,
        methods: [r.method as apigw.HttpMethod],
        integration: integrations[r.service]!,
        authorizer: r.auth === 'jwt' ? jwt : iamAuth,
      });
    }

    // ---------------- seeding ----------------
    const provider = new cr.Provider(this, 'SeedProvider', { onEventHandler: f.seed!, logGroup: new logs.LogGroup(this, 'SeedProviderLogs', { retention }) });
    const defaultsHash = createHash('sha256').update(readFileSync(join(props.lambdaDir, 'seed', 'defaults.json'))).digest('hex');
    new CustomResource(this, 'SeedDefaults', {
      serviceToken: provider.serviceToken,
      properties: { Version: props.version, DefaultsSha256: defaultsHash, ...(props.adminEmail ? { AdminEmail: props.adminEmail } : {}) },
    });

    // ---------------- console runtime config ----------------
    new s3deploy.BucketDeployment(this, 'ConsoleRuntimeConfig', {
      destinationBucket: props.consoleBucket,
      sources: [
        s3deploy.Source.jsonData('config.json', {
          apiUrl: this.api.apiEndpoint,
          cognitoDomain: `https://${props.cognitoDomainPrefix}.auth.${Aws.REGION}.amazoncognito.com`,
          clientId: props.userPoolClient.userPoolClientId,
          redirectUri: `${props.consoleUrl}/`,
          region: Aws.REGION,
          installationName: name,
          stageLabel: props.stageLabel,
          version: props.version,
        }),
      ],
      prune: false,
      distribution: props.distribution,
      distributionPaths: ['/config.json'],
    });

    Tags.of(this).add('acp:component', 'application');
    new CfnOutput(this, OUTPUTS.apiUrl, { value: this.api.apiEndpoint });
    new CfnOutput(this, OUTPUTS.agentApiId, { value: this.api.apiId });
    new CfnOutput(this, OUTPUTS.opsFunction, { value: f.ops!.functionName });
    new CfnOutput(this, OUTPUTS.boundaryPolicyArn, { value: this.boundaryPolicy.managedPolicyArn });
    new CfnOutput(this, OUTPUTS.version, { value: props.version });
    new CfnOutput(this, OUTPUTS.bedrockLogBucket, { value: logBucketName });
  }
}
