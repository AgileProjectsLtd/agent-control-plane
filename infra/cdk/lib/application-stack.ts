// SPDX-License-Identifier: Apache-2.0
// Application: the HTTP API (Cognito JWT) served by one function, the AWS administrator's function and
// daily housekeeping, each with least-privilege grants. Unless installed with agentControl=off, also the agents
// function (the only holder of permissions over AI agents in the account, and of nothing else) and its daily check.
// No use case runtime, workflow engine, queue or code deployment capability exists here, and no function may
// invoke an agent, a runtime or a model.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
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
import { LAMBDA_ENV, OUTPUTS, ROUTES, WORKSPACE_HEADER, agentsFunctionName, opsFunctionName, tablePrefix, type AgentControlMode, type InstallOptions } from '@acp/contracts';
import { AGENT_FUNCTIONS, LAMBDA_ENTRIES, type FunctionKey } from './lambda-entries';
import type { LogicalTable } from './foundation-stack';

/** Sends a route to a function without adding a permission for it: the stack grants one for the whole API. */
class SharedFunctionIntegration extends apigw.HttpRouteIntegration {
  constructor(id: string, private readonly handler: lambda.IFunction) {
    super(id);
  }

  bind(): apigw.HttpRouteIntegrationConfig {
    return {
      type: apigw.HttpIntegrationType.AWS_PROXY,
      uri: this.handler.functionArn,
      payloadFormatVersion: apigw.PayloadFormatVersion.VERSION_2_0,
    };
  }
}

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
  cognitoDomainPrefix: string;
  consoleUrl: string;
  consoleBucket: s3.IBucket;
  distribution: cloudfront.IDistribution;
  /** Directory containing dist/lambdas/<name>/ bundles. */
  lambdaDir: string;
  /** What the installation may do with AI agents in this AWS account. Default `full`. */
  agentControl?: AgentControlMode;
  /** Regions in which agents are looked for. Default: the stack's own region. */
  agentRegions?: string[];
  /** Limits switching to agent aliases and runtimes that carry this tag. */
  agentTag?: { key: string; value: string };
}

/** Physical function name. The ops name is part of the deployment contract (the `ac` CLI invokes it by name). */
export const functionName = (installationName: string, key: FunctionKey) => (key === 'ops' ? opsFunctionName(installationName) : key === 'agents' ? agentsFunctionName(installationName) : `acp-${installationName}-${key}`);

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
  // The agents function holds permissions over agents and none over the installation's data.
  agents: { registry: [], config: [], ledger: [], audit: [] },
  // The daily check records what it found: agents and links in `registry`, usage read from AWS in `ledger`, and an
  // audit entry. It reads no card and no setting, and deletes nothing.
  'agent-sync': { registry: [...READ, ...PUT], config: [], ledger: [...READ, ...PUT], audit: PUT },
};

/**
 * What the agents function may do at AWS, and nothing else. Written out here, in one place, so that it can be
 * read and tested. No action invokes an agent, a runtime or a model; none creates or deletes one; none touches IAM.
 */
export const AGENT_ACTIONS = {
  /** Finding agents. AWS offers no narrower resource for listing. */
  list: ['bedrock:ListAgents', 'bedrock-agentcore:ListAgentRuntimes'],
  /** Whether a Bedrock agent's aliases accept requests. */
  aliasesRead: ['bedrock:ListAgentAliases'],
  /** Whether a runtime exists and what its resource-based policy says. */
  runtimeRead: ['bedrock-agentcore:GetAgentRuntime', 'bedrock-agentcore:GetResourcePolicy'],
  /** How often agents were used, and how many model tokens and compute hours that took. */
  metrics: ['cloudwatch:ListMetrics', 'cloudwatch:GetMetricData'],
  /** AWS's public list prices, for the estimate of cost. It reads no bill, no account and no usage. */
  prices: ['pricing:GetProducts'],
  /** Switching a Bedrock agent: read one alias, then set whether it accepts requests. */
  aliasRead: ['bedrock:GetAgentAlias'],
  aliasSwitch: ['bedrock:UpdateAgentAlias'],
  /** Switching an AgentCore runtime: add or remove one statement in its resource-based policy. */
  runtimeSwitch: ['bedrock-agentcore:PutResourcePolicy', 'bedrock-agentcore:DeleteResourcePolicy'],
  /** Only when switching is limited to a tag: whether an alias or a runtime carries it. */
  aliasTags: ['bedrock:ListTagsForResource'],
  runtimeTags: ['bedrock-agentcore:ListTagsForResource'],
} as const;

/** Functions that erase deleted workspaces: the only ones allowed to delete objects. */
const ERASERS: FunctionKey[] = ['ops', 'housekeeping'];

const TIMEOUT_SECONDS: Record<FunctionKey, number> = { api: 29, ops: 900, housekeeping: 900, agents: 120, 'agent-sync': 900 };

export class ApplicationStack extends Stack {
  readonly api: apigw.HttpApi;
  /** `agents` and `agent-sync` are absent when installed with agentControl=off. */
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
    // The two functions that can make an account tell Cognito where the console is, for the invitation's button.
    const poolEnv: Record<string, string> = { [LAMBDA_ENV.userPoolId]: props.userPool.userPoolId, [LAMBDA_ENV.consoleAddress]: props.consoleUrl };
    const signInEnv: Record<string, string> = {
      ...poolEnv,
      [LAMBDA_ENV.userPoolClientId]: props.userPoolClient.userPoolClientId,
      [LAMBDA_ENV.issuer]: issuer,
    };
    const objects = props.configBucket.arnForObjects(`${OBJECT_PREFIX}*`);
    const agentControl: AgentControlMode = props.agentControl ?? 'full';
    const agentRegions = props.agentRegions?.length ? [...new Set(props.agentRegions)] : [Aws.REGION];
    // What the functions that use the connection are told about it. The agents function is told the same.
    const agentEnv: Record<string, string> =
      agentControl === 'off'
        ? {}
        : {
            [LAMBDA_ENV.agentControl]: agentControl,
            [LAMBDA_ENV.agentRegions]: agentRegions.join(','),
            ...(props.agentTag && agentControl === 'full' ? { [LAMBDA_ENV.agentTag]: `${props.agentTag.key}=${props.agentTag.value}` } : {}),
          };
    const callerEnv: Record<string, string> = agentControl === 'off' ? {} : { ...agentEnv, [LAMBDA_ENV.agentsFunction]: agentsFunctionName(name) };
    const environmentOf = (key: FunctionKey): Record<string, string> => {
      switch (key) {
        case 'api':
          return { ...stateEnv, ...signInEnv, ...callerEnv };
        case 'ops':
          return { ...stateEnv, ...poolEnv };
        case 'agents':
          // No table, no bucket, no user pool: it is told only what it may look at.
          return { ...agentEnv, NODE_OPTIONS: '--enable-source-maps' };
        case 'agent-sync':
          return { ...stateEnv, ...callerEnv };
        default:
          return stateEnv;
      }
    };
    for (const e of LAMBDA_ENTRIES) {
      if (agentControl === 'off' && AGENT_FUNCTIONS.includes(e.name)) continue;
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
        environment: environmentOf(e.name),
        tracing: lambda.Tracing.ACTIVE,
      });
      this.functions[e.name] = fn;
      for (const [t, actions] of Object.entries(TABLE_ACCESS[e.name]) as Array<[LogicalTable, string[]]>) {
        if (actions.length === 0) continue;
        const table = props.tables[t];
        fn.addToRolePolicy(new iam.PolicyStatement({ sid: `Table${t.replace(/^\w/, (c) => c.toUpperCase())}`, actions, resources: [table.tableArn, `${table.tableArn}/index/*`] }));
      }
      if (AGENT_FUNCTIONS.includes(e.name)) {
        // Neither reads nor writes objects: cards and settings are not their business.
      } else if (ERASERS.includes(e.name)) {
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

    // ---------------- AI agents in this AWS account ----------------
    if (agentControl !== 'off') {
      const A = AGENT_ACTIONS;
      // Resources are this account's, in the regions named at install, and nothing wider.
      const arns = (service: 'bedrock' | 'bedrock-agentcore', resource: string) => agentRegions.map((region) => `arn:${Aws.PARTITION}:${service}:${region}:${Aws.ACCOUNT_ID}:${resource}`);
      const agentArns = arns('bedrock', 'agent/*');
      const aliasArns = arns('bedrock', 'agent-alias/*');
      const runtimeArns = arns('bedrock-agentcore', 'runtime/*');
      const endpointArns = arns('bedrock-agentcore', 'runtime/*/runtime-endpoint/*');
      const g = (sid: string, actions: readonly string[], resources: string[], conditions?: Record<string, Record<string, string>>) =>
        f.agents.addToRolePolicy(new iam.PolicyStatement({ sid, actions: [...actions], resources, ...(conditions ? { conditions } : {}) }));
      g('AgentsFind', A.list, ['*']);
      g('AgentAliasesRead', A.aliasesRead, agentArns);
      g('RuntimesRead', A.runtimeRead, runtimeArns);
      g('AgentUsageRead', A.metrics, ['*']);
      // The public price list has no resource to narrow to: it is the same for every AWS account.
      g('ListPricesRead', A.prices, ['*']);
      if (agentControl === 'full') {
        // With a tag named at install, AWS itself refuses to let this function switch anything that does not carry it.
        const tagged = props.agentTag ? { StringEquals: { [`aws:ResourceTag/${props.agentTag.key}`]: props.agentTag.value } } : undefined;
        g('AgentAliasRead', A.aliasRead, aliasArns);
        g('AgentAliasSwitch', A.aliasSwitch, aliasArns, tagged);
        g('RuntimePolicySwitch', A.runtimeSwitch, runtimeArns, tagged);
        if (props.agentTag) {
          g('AgentAliasTagsRead', A.aliasTags, aliasArns);
          g('RuntimeTagsRead', A.runtimeTags, runtimeArns);
        }
        // A runtime's ARN pattern also matches its endpoints. Only the runtime's own policy is ever written.
        f.agents.addToRolePolicy(new iam.PolicyStatement({ sid: 'EndpointPoliciesNever', effect: iam.Effect.DENY, actions: [...A.runtimeSwitch], resources: endpointArns }));
      }
      // The API (a person pausing, linking or refreshing) and the daily check ask the agents function. Nothing else may.
      for (const fn of [f.api, f['agent-sync']]) fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'AgentsAsk', actions: ['lambda:InvokeFunction'], resources: [f.agents.functionArn] }));
      new events.Rule(this, 'AgentSync', {
        ruleName: `acp-${name}-agent-sync`,
        description: 'Daily: look at the AI agents in this AWS account (state, drift, usage). Changes nothing at AWS.',
        schedule: events.Schedule.rate(Duration.days(1)),
        targets: [new targets.LambdaFunction(f['agent-sync'], { retryAttempts: 2 })],
      });
    }

    // Once a day, erase what deleted workspaces held (never use case work).
    new events.Rule(this, 'Housekeeping', {
      ruleName: `acp-${name}-housekeeping`,
      description: 'Daily: erase the contents of deleted workspaces',
      schedule: events.Schedule.rate(Duration.days(1)),
      targets: [new targets.LambdaFunction(f.housekeeping, { retryAttempts: 2 })],
    });

    // Error alarms: the API people use, and the jobs nobody watches.
    for (const key of ['api', 'housekeeping', ...(agentControl === 'off' ? [] : (['agent-sync'] as const))] as const) {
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
      jwtAudience: [props.userPoolClient.userPoolClientId],
      identitySource: ['$request.header.Authorization'],
    });
    // One permission for the whole API, not one per route: AWS keeps a function's permissions in a single
    // policy of at most 20,480 bytes, and one statement per route would not fit.
    const integration = new SharedFunctionIntegration('Integration-api', f.api);
    for (const r of ROUTES) this.api.addRoutes({ path: r.path, methods: [r.method as apigw.HttpMethod], integration, authorizer: jwt });
    f.api.addPermission('ApiInvoke', {
      principal: new iam.ServicePrincipal('apigateway.amazonaws.com'),
      sourceArn: Stack.of(this).formatArn({ service: 'execute-api', resource: this.api.apiId, resourceName: '*/*/api/*' }),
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
    new CfnOutput(this, OUTPUTS.opsFunction, { value: f.ops.functionName });
    new CfnOutput(this, OUTPUTS.version, { value: props.version });
    new CfnOutput(this, OUTPUTS.installOptions, { value: JSON.stringify(props.installOptions ?? { adminEmail: props.adminEmail }), description: 'The choices made at install; an upgrade reuses them' });
  }
}
