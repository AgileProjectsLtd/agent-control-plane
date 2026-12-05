// SPDX-License-Identifier: Apache-2.0
// Application: the HTTP API (Cognito JWT) served by one function, the AWS administrator's function and
// daily housekeeping, each with least-privilege grants.
// No use case runtime, workflow engine, queue or code deployment capability exists here.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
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
import type { Construct } from 'constructs';
import { LAMBDA_ENV, OUTPUTS, ROUTES, WORKSPACE_HEADER, opsFunctionName, tablePrefix, type InstallOptions } from '@acp/contracts';
import { LAMBDA_ENTRIES, type FunctionKey } from './lambda-entries';
import type { LogicalTable } from './foundation-stack';

export interface ApplicationStackProps extends StackProps {
  installationName: string;
  /** The organisation's first administrator, named at install. Every function is told; none starts without it. */
  adminEmail: string;
  /** The choices made at install, published as a stack output so that an upgrade keeps them. */
  installOptions?: InstallOptions;
  stageLabel: string;
  version: string;
  logRetentionDays: number;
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

/** Physical function name. The ops name is part of the deployment contract (the `ac` CLI invokes it by name). */
export const functionName = (installationName: string, key: FunctionKey) => (key === 'ops' ? opsFunctionName(installationName) : `acp-${installationName}-${key}`);

/** Every object the product stores belongs to one workspace and lives under this key prefix. */
export const OBJECT_PREFIX = 'workspaces/';

// The DynamoDB actions the store uses. Transactions are authorised item by item through PutItem, DeleteItem and
// ConditionCheckItem. Nothing uses UpdateItem or Scan, so nobody is granted them.
const READ = ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:ConditionCheckItem'];
const PUT = ['dynamodb:PutItem'];
/** Bulk removal goes through BatchWriteItem, which can also write: it is granted only together with PutItem or to the erasing functions. */
const REMOVE = ['dynamodb:DeleteItem', 'dynamodb:BatchWriteItem'];
/** Finding what a deleted workspace holds (index `ws`) and removing it. */
const ERASE = ['dynamodb:Query', ...REMOVE];

/**
 * Table actions per function.
 * - api: reads and writes; removes items only in `registry` (members, invitations, pending-request locks). The audit
 *   table is append-only for it: PutItem, never update or delete.
 * - housekeeping: erases what deleted workspaces hold, in all four tables, and records the outcome in `registry`.
 * - ops: the same erasing (action `purge`), an administrator's invitation or role in `registry`, and an audit entry for it.
 */
export const TABLE_ACCESS: Record<FunctionKey, Record<LogicalTable, string[]>> = {
  api: { registry: [...READ, ...PUT, ...REMOVE], config: [...READ, ...PUT], ledger: [...READ, ...PUT], audit: ['dynamodb:GetItem', 'dynamodb:Query', ...PUT] },
  ops: { registry: [...READ, ...PUT, ...REMOVE], config: ERASE, ledger: ERASE, audit: [...ERASE, ...PUT] },
  housekeeping: { registry: [...READ, ...PUT, ...REMOVE], config: ERASE, ledger: ERASE, audit: ERASE },
};

/** Functions that erase deleted workspaces: the only ones allowed to delete objects. */
const ERASERS: FunctionKey[] = ['ops', 'housekeeping'];

const TIMEOUT_SECONDS: Record<FunctionKey, number> = { api: 29, ops: 900, housekeeping: 900 };

export class ApplicationStack extends Stack {
  readonly api: apigw.HttpApi;
  readonly functions = {} as Record<FunctionKey, lambda.Function>;

  constructor(scope: Construct, id: string, props: ApplicationStackProps) {
    super(scope, id, props);
    const name = props.installationName;
    const retention = (Object.values(logs.RetentionDays) as number[]).includes(props.logRetentionDays) ? (props.logRetentionDays as logs.RetentionDays) : logs.RetentionDays.ONE_MONTH;

    // ---------------- API ----------------
    this.api = new apigw.HttpApi(this, 'Api', {
      apiName: `acp-${name}`,
      description: 'Agent Control Plane: /api/v1 (Cognito JWT)',
      corsPreflight: {
        allowOrigins: [props.consoleUrl],
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.PATCH, apigw.CorsHttpMethod.PUT, apigw.CorsHttpMethod.DELETE],
        allowHeaders: ['authorization', 'content-type', WORKSPACE_HEADER],
        exposeHeaders: ['x-request-id', 'content-disposition'],
        maxAge: Duration.hours(1),
      },
      createDefaultStage: true,
    });
    const stage = this.api.defaultStage!.node.defaultChild as apigw.CfnStage;
    stage.defaultRouteSettings = { throttlingBurstLimit: 200, throttlingRateLimit: 100, detailedMetricsEnabled: true };
    // Logs go when this stack goes. A log group left behind under a fixed name would stop the stack being created
    // again (a retried first install, or installing again after an uninstall). The data is in the foundation stack.
    const accessLogs = new logs.LogGroup(this, 'ApiAccessLogs', { retention, removalPolicy: RemovalPolicy.DESTROY });
    stage.accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      format: JSON.stringify({ requestId: '$context.requestId', routeKey: '$context.routeKey', status: '$context.status', latency: '$context.responseLatency', error: '$context.authorizer.error' }),
    };

    // ---------------- functions ----------------
    const issuer = `https://cognito-idp.${Aws.REGION}.amazonaws.com/${props.userPool.userPoolId}`;
    // Every function needs to know the installation, who its first administrator is and where its state is. Only
    // the API function verifies sign-in tokens. It and the ops function make accounts for invited people, so both
    // are told which user pool; housekeeping is not.
    const stateEnv: Record<string, string> = {
      [LAMBDA_ENV.installationName]: name,
      [LAMBDA_ENV.adminEmail]: props.adminEmail,
      [LAMBDA_ENV.tablePrefix]: tablePrefix(name),
      [LAMBDA_ENV.configBucket]: props.configBucket.bucketName,
      [LAMBDA_ENV.version]: props.version,
      NODE_OPTIONS: '--enable-source-maps',
    };
    const poolEnv: Record<string, string> = { [LAMBDA_ENV.userPoolId]: props.userPool.userPoolId };
    const signInEnv: Record<string, string> = {
      ...poolEnv,
      [LAMBDA_ENV.userPoolClientId]: props.userPoolClient.userPoolClientId,
      ...(props.automationClient ? { [LAMBDA_ENV.automationClientId]: props.automationClient.userPoolClientId } : {}),
      [LAMBDA_ENV.issuer]: issuer,
    };
    const objects = props.configBucket.arnForObjects(`${OBJECT_PREFIX}*`);
    for (const e of LAMBDA_ENTRIES) {
      const dir = join(props.lambdaDir, e.name);
      if (!existsSync(join(dir, 'index.mjs'))) throw new Error(`missing Lambda bundle ${dir}; run pnpm build:lambdas`);
      const physicalName = functionName(name, e.name);
      const logGroup = new logs.LogGroup(this, `Logs-${e.name}`, { logGroupName: `/aws/lambda/${physicalName}`, retention, removalPolicy: RemovalPolicy.DESTROY });
      const fn = new lambda.Function(this, `Fn-${e.name}`, {
        functionName: physicalName,
        description: e.description,
        runtime: lambda.Runtime.NODEJS_24_X,
        architecture: lambda.Architecture.ARM_64,
        handler: 'index.handler',
        code: lambda.Code.fromAsset(dir),
        memorySize: 1024,
        timeout: Duration.seconds(TIMEOUT_SECONDS[e.name]),
        logGroup,
        environment: e.name === 'api' ? { ...stateEnv, ...signInEnv } : e.name === 'ops' ? { ...stateEnv, ...poolEnv } : stateEnv,
        tracing: lambda.Tracing.ACTIVE,
      });
      this.functions[e.name] = fn;
      for (const [t, actions] of Object.entries(TABLE_ACCESS[e.name]) as Array<[LogicalTable, string[]]>) {
        const table = props.tables[t];
        fn.addToRolePolicy(new iam.PolicyStatement({ sid: `Table${t.replace(/^\w/, (c) => c.toUpperCase())}`, actions, resources: [table.tableArn, `${table.tableArn}/index/*`] }));
      }
      if (ERASERS.includes(e.name)) {
        // A deleted workspace's objects are removed with every stored version. These functions never read or write objects.
        fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ObjectsFind', actions: ['s3:ListBucketVersions'], resources: [props.configBucket.bucketArn], conditions: { StringLike: { 's3:prefix': `${OBJECT_PREFIX}*` } } }));
        fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ObjectsErase', actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'], resources: [objects] }));
      } else {
        // Writes are create-only (enforced by the bucket policy); the API function can never delete an object.
        fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ObjectsReadWrite', actions: ['s3:GetObject', 's3:PutObject'], resources: [objects] }));
      }
    }
    const f = this.functions;

    // Nobody can make their own account. The API function (when an administrator invites someone) and the ops
    // function (for the administrator named at install, or to recover access) look a person up and make an
    // account, which Cognito then emails. Neither can change, disable, delete or list anyone in the user pool,
    // set a password or read one.
    for (const fn of [f.api, f.ops]) {
      fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'Accounts', actions: ['cognito-idp:AdminGetUser', 'cognito-idp:AdminCreateUser'], resources: [props.userPool.userPoolArn] }));
    }

    // The only schedule: once a day, erase what deleted workspaces held (never use case work).
    new events.Rule(this, 'Housekeeping', {
      ruleName: `acp-${name}-housekeeping`,
      description: 'Daily: erase the contents of deleted workspaces',
      schedule: events.Schedule.rate(Duration.days(1)),
      targets: [new targets.LambdaFunction(f.housekeeping, { retryAttempts: 2 })],
    });

    // Error alarms: the API people use, and the job nobody watches.
    for (const key of ['api', 'housekeeping'] as const) {
      new cloudwatch.Alarm(this, `Errors-${key}`, {
        alarmName: `${functionName(name, key)}-errors`,
        metric: f[key].metricErrors({ period: key === 'api' ? Duration.minutes(5) : Duration.days(1) }),
        threshold: key === 'api' ? 5 : 1,
        evaluationPeriods: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
    }

    // ---------------- routes ----------------
    const jwt = new HttpJwtAuthorizer('CognitoJwt', issuer, {
      jwtAudience: [props.userPoolClient.userPoolClientId, ...(props.automationClient ? [props.automationClient.userPoolClientId] : [])],
      identitySource: ['$request.header.Authorization'],
    });
    const integration = new HttpLambdaIntegration('Integration-api', f.api, { payloadFormatVersion: apigw.PayloadFormatVersion.VERSION_2_0 });
    for (const r of ROUTES) this.api.addRoutes({ path: r.path, methods: [r.method as apigw.HttpMethod], integration, authorizer: jwt });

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
    new CfnOutput(this, OUTPUTS.opsFunction, { value: f.ops.functionName });
    new CfnOutput(this, OUTPUTS.version, { value: props.version });
    new CfnOutput(this, OUTPUTS.installOptions, { value: JSON.stringify(props.installOptions ?? { adminEmail: props.adminEmail }), description: 'The choices made at install; an upgrade reuses them' });
  }
}
