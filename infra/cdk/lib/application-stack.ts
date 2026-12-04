// SPDX-License-Identifier: Apache-2.0
// Application: HTTP API (Cognito JWT), one Lambda per service with least-privilege grants,
// the aggregation schedule, the ops function and default seeding.
// No agent runtime, workflow engine, queue or code deployment capability exists here.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Aws, CfnOutput, CustomResource, Duration, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import type * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import type * as cognito from 'aws-cdk-lib/aws-cognito';
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as cr from 'aws-cdk-lib/custom-resources';
import type { Construct } from 'constructs';
import { LAMBDA_ENV, OUTPUTS, ROUTES, opsFunctionName, tablePrefix, type ServiceName } from '@acp/contracts';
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
}

type Access = 'r' | 'rw';
const READ = ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:BatchGetItem', 'dynamodb:ConditionCheckItem', 'dynamodb:DescribeTable'];
const WRITE = ['dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:UpdateItem'];

/** Table access per function. Audit is append-only: writers receive PutItem only. */
export const TABLE_ACCESS: Record<string, Partial<Record<LogicalTable, Access | 'append' | 'append+r'>>> = {
  'control-api': { registry: 'rw', config: 'rw', ledger: 'r', aggregates: 'r', audit: 'append+r' },
  ops: { registry: 'rw', config: 'rw', runs: 'rw', ledger: 'rw', aggregates: 'rw', audit: 'append+r' },
  seed: { registry: 'r', config: 'rw', audit: 'append' },
  'reporting-api': { registry: 'rw', config: 'r', runs: 'r', ledger: 'r', aggregates: 'r', audit: 'append+r' },
  aggregates: { registry: 'r', runs: 'r', ledger: 'r', aggregates: 'rw' },
};

/** Config bucket access per function (writes are create-only, enforced by bucket policy). */
const BUCKET_ACCESS: Record<string, 'r' | 'rw'> = {
  'control-api': 'rw',
  ops: 'rw',
  seed: 'rw',
  'reporting-api': 'r',
  aggregates: 'r',
};

const SERVICE_FUNCTION: Record<ServiceName, string> = {
  'control-api': 'control-api',
  'reporting-api': 'reporting-api',
};

export class ApplicationStack extends Stack {
  readonly api: apigw.HttpApi;
  readonly functions: Record<string, lambda.Function> = {};

  constructor(scope: Construct, id: string, props: ApplicationStackProps) {
    super(scope, id, props);
    const name = props.installationName;
    const prefix = tablePrefix(name);
    const retention = (Object.values(logs.RetentionDays) as number[]).includes(props.logRetentionDays) ? (props.logRetentionDays as logs.RetentionDays) : logs.RetentionDays.ONE_MONTH;

    // ---------------- API ----------------
    this.api = new apigw.HttpApi(this, 'Api', {
      apiName: `acp-${name}`,
      description: 'Agent Control Plane: /api/v1 (Cognito JWT)',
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
      format: JSON.stringify({ requestId: '$context.requestId', routeKey: '$context.routeKey', status: '$context.status', latency: '$context.responseLatency', error: '$context.authorizer.error' }),
    };

    // ---------------- functions ----------------
    const baseEnv: Record<string, string> = {
      [LAMBDA_ENV.installationName]: name,
      [LAMBDA_ENV.tablePrefix]: prefix,
      [LAMBDA_ENV.configBucket]: props.configBucket.bucketName,
      [LAMBDA_ENV.userPoolId]: props.userPool.userPoolId,
      [LAMBDA_ENV.userPoolClientId]: props.userPoolClient.userPoolClientId,
      ...(props.automationClient ? { [LAMBDA_ENV.automationClientId]: props.automationClient.userPoolClientId } : {}),
      [LAMBDA_ENV.issuer]: `https://cognito-idp.${Aws.REGION}.amazonaws.com/${props.userPool.userPoolId}`,
      [LAMBDA_ENV.version]: props.version,
      NODE_OPTIONS: '--enable-source-maps',
    };
    const timeouts: Record<string, number> = { ops: 300, seed: 300, aggregates: 300 };
    const memory: Record<string, number> = { aggregates: 1024, ops: 1024, 'reporting-api': 1024 };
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
        environment: baseEnv,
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
    // Schedules (ACP control transactions only; never agent work).
    const schedule = (id: string, fn: lambda.IFunction, rate: Duration, input?: Record<string, unknown>) =>
      new events.Rule(this, id, {
        ruleName: `acp-${name}-${id.toLowerCase()}`,
        schedule: events.Schedule.rate(rate),
        targets: [new targets.LambdaFunction(fn, { event: input ? events.RuleTargetInput.fromObject(input) : undefined, retryAttempts: 2 })],
      });
    schedule('Aggregation', f.aggregates!, Duration.minutes(5), { days: 2 });

    // Function error alarms for the human API.
    for (const fnName of ['control-api', 'reporting-api']) {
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
    const integrations: Partial<Record<ServiceName, HttpLambdaIntegration>> = {};
    for (const r of ROUTES) {
      const fnName = SERVICE_FUNCTION[r.service];
      integrations[r.service] ??= new HttpLambdaIntegration(`Integration-${r.service}`, f[fnName]!, { payloadFormatVersion: apigw.PayloadFormatVersion.VERSION_2_0 });
      this.api.addRoutes({
        path: r.path,
        methods: [r.method as apigw.HttpMethod],
        integration: integrations[r.service]!,
        authorizer: jwt,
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
    new CfnOutput(this, OUTPUTS.opsFunction, { value: f.ops!.functionName });
    new CfnOutput(this, OUTPUTS.version, { value: props.version });
  }
}
