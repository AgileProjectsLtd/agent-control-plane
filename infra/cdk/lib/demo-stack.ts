// SPDX-License-Identifier: Apache-2.0
// OPT-IN interactive demo installation. Deployed only through
// bin/demo.ts; the customer app (bin/app.ts) never references this stack. One shared stack
// serves every visitor: per-visitor isolation is logical (workspace scope in @acp/demo), never
// per-visitor infrastructure. The runtime holds no model, email, IAM or deployment
// capability: it can only read/write its own tables and bucket, with explicit denies.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Aws, CfnOutput, Duration, Fn, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import { DEMO_LIMITS, TABLE_NAMES, physicalTableName } from '@acp/contracts';
import { TABLE_INDEXES, type LogicalTable } from './foundation-stack';

/** Actions the demo runtime must never be able to perform, even if a grant were added by mistake. */
export const DEMO_DENIED_ACTIONS = [
  'bedrock:*',
  'bedrock-agentcore:*',
  'sagemaker:InvokeEndpoint*',
  'ses:*',
  'sesv2:*',
  'iam:*',
  'sts:AssumeRole',
  'secretsmanager:*',
  'lambda:*',
  'cloudformation:*',
  'cognito-idp:*',
];

export const demoInstallationName = (base: string) => `${base}-demo`;

export interface DemoStackProps extends StackProps {
  /** Base installation name; physical resources use `acp-<base>-demo-*`, the stack `<base>-demo-app`. */
  installationName: string;
  version: string;
  sourceCommit?: string;
  lambdaDir: string;
  consoleAssetDir: string;
  /** Exact browser origins allowed for mutations (e.g. https://demo.agentcontrolplane.app). */
  allowedOrigins: string[];
  domainName?: string;
  certificateArn?: string;
  reservedConcurrency: number;
  throttle: { rateLimit: number; burstLimit: number };
  limits?: Partial<Record<keyof typeof DEMO_LIMITS, number>>;
  /** Operator-set default kill switch (also toggleable at runtime via the DEMOCONTROL item). */
  disabled?: boolean;
  /** Existing SNS topic (same account/region) notified by every demo alarm. */
  alarmTopicArn?: string;
  /**
   * Path-prefix hosting (e.g. '/demo'): an outer CloudFront distribution serves the demo at
   * `<publicOrigin>/demo/` and strips the prefix before forwarding to this stack's distribution.
   * The console's `<base href>`, its API base and the session cookie path are set to the prefix.
   */
  publicBasePath?: string;
  /** Exact public origin when served behind an outer distribution (e.g. https://agentcontrolplane.app); must be an allowed origin. */
  publicOrigin?: string;
}

export const PUBLIC_BASE_PATH_PATTERN = /^\/[a-z0-9-]+$/;
/** Placeholder emitted by the console build (apps/console/index.html). */
export const CONSOLE_BASE_PLACEHOLDER = '<base href="/" />';

/**
 * Runtime console configuration (config.json) for the demo; the API base is the public prefix when path-hosted,
 * and the console's logo leads back to the public origin's website when there is one.
 */
export const demoConsoleConfig = (version: string, sourceCommit: string | undefined, basePath = '', publicOrigin?: string) => ({
  mode: 'demo' as const,
  ...(basePath ? { apiUrl: basePath } : {}),
  ...(publicOrigin ? { homeUrl: `${publicOrigin}/` } : {}),
  release: { version, sourceCommit: sourceCommit ?? null },
});

/** Rewrites the console's `<base href>` for path-prefix hosting; throws if the build lacks the placeholder. */
export function rewriteConsoleBase(indexHtml: string, basePath: string): string {
  if (!PUBLIC_BASE_PATH_PATTERN.test(basePath)) throw new Error(`publicBasePath ${basePath} must match ${PUBLIC_BASE_PATH_PATTERN} (no trailing slash)`);
  if (indexHtml.split(CONSOLE_BASE_PLACEHOLDER).length !== 2) throw new Error(`console index.html must contain exactly one ${CONSOLE_BASE_PLACEHOLDER} for publicBasePath hosting; rebuild the console from this version`);
  return indexHtml.replace(CONSOLE_BASE_PLACEHOLDER, `<base href="${basePath}/" />`);
}

/** CSP for the demo console: API is same-origin behind CloudFront; no third-party origins. */
export const DEMO_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

export class DemoStack extends Stack {
  readonly tables = {} as Record<LogicalTable, dynamodb.Table>;
  readonly blobBucket: s3.Bucket;
  readonly fn: lambda.Function;
  readonly api: apigw.HttpApi;
  readonly distribution: cloudfront.Distribution;

  constructor(scope: Construct, id: string, props: DemoStackProps) {
    super(scope, id, props);
    const inst = demoInstallationName(props.installationName);
    const basePath = props.publicBasePath ?? '';
    if (basePath && !PUBLIC_BASE_PATH_PATTERN.test(basePath)) throw new Error(`publicBasePath ${basePath} must match ${PUBLIC_BASE_PATH_PATTERN} (no trailing slash)`);
    if (props.publicOrigin && !props.allowedOrigins.includes(props.publicOrigin)) throw new Error(`publicOrigin ${props.publicOrigin} must also be listed in allowedOrigins`);
    Tags.of(this).add('Project', 'AgentControlPlane');
    Tags.of(this).add('Installation', inst);
    Tags.of(this).add('Environment', 'demo');
    Tags.of(this).add('ManagedBy', 'AgentControlPlane');
    Tags.of(this).add('acp:demo', 'true');

    // State: same logical tables as the product; every item carries `ttl` (workspace expiry).
    for (const t of TABLE_NAMES) {
      const table = new dynamodb.Table(this, `Table-${t}`, {
        tableName: physicalTableName(inst, t),
        partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        encryption: dynamodb.TableEncryption.AWS_MANAGED,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: false },
        timeToLiveAttribute: 'ttl',
        removalPolicy: RemovalPolicy.DESTROY, // synthetic, disposable data only
      });
      for (const idx of TABLE_INDEXES[t]) {
        table.addGlobalSecondaryIndex({ indexName: idx, partitionKey: { name: `${idx}pk`, type: dynamodb.AttributeType.STRING }, sortKey: { name: `${idx}sk`, type: dynamodb.AttributeType.STRING }, projectionType: dynamodb.ProjectionType.ALL });
      }
      this.tables[t] = table;
    }

    // Workspace configuration blobs; expire one day after creation (workspaces live ≤ 2 hours).
    this.blobBucket = new s3.Bucket(this, 'BlobBucket', {
      bucketName: `acp-${inst}-blobs-${Aws.ACCOUNT_ID}-${Aws.REGION}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      lifecycleRules: [{ id: 'expire-workspaces', prefix: 'workspaces/', expiration: Duration.days(1) }],
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const dir = join(props.lambdaDir, 'demo-api');
    if (!existsSync(join(dir, 'index.mjs')) || !existsSync(join(dir, 'demo-content.json'))) throw new Error(`missing demo bundle ${dir}; run pnpm build:lambdas`);
    const logGroup = new logs.LogGroup(this, 'DemoApiLogs', { logGroupName: `/aws/lambda/acp-${inst}-api`, retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY });
    this.fn = new lambda.Function(this, 'DemoApi', {
      functionName: `acp-${inst}-api`,
      description: 'Interactive demo API (synthetic only; no inference, email, IAM or external calls)',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(dir),
      memorySize: 1024,
      timeout: Duration.seconds(25),
      reservedConcurrentExecutions: props.reservedConcurrency,
      logGroup,
      environment: {
        ACP_INSTALLATION_NAME: inst,
        ACP_TABLE_PREFIX: `acp-${inst}-`,
        ACP_DEMO_BUCKET: this.blobBucket.bucketName,
        ACP_DEMO_ALLOWED_ORIGINS: props.allowedOrigins.join(','),
        ACP_DEMO_DISABLED: props.disabled ? 'true' : 'false',
        ACP_DEMO_LIMITS: JSON.stringify(props.limits ?? {}),
        ACP_VERSION: props.version,
        ACP_SOURCE_COMMIT: props.sourceCommit ?? '',
        ACP_DEMO_COOKIE_PATH: basePath || '/',
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    const tableArns = Object.values(this.tables).flatMap((t) => [t.tableArn, `${t.tableArn}/index/*`]);
    this.fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'DemoTables', actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:Query', 'dynamodb:BatchWriteItem', 'dynamodb:ConditionCheckItem', 'dynamodb:UpdateItem'], resources: tableArns }));
    // TransactWriteItems is authorised per item via PutItem/DeleteItem/ConditionCheckItem on these tables.
    this.fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'DemoBlobs', actions: ['s3:GetObject', 's3:PutObject'], resources: [this.blobBucket.arnForObjects('workspaces/*')] }));
    this.fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'DenyEverythingRisky', effect: iam.Effect.DENY, actions: DEMO_DENIED_ACTIONS, resources: ['*'] }));

    this.api = new apigw.HttpApi(this, 'DemoHttpApi', {
      apiName: `acp-${inst}-api`,
      description: 'Interactive demo API (session cookie auth in code; no JWT/IAM authorizers)',
      createDefaultStage: false,
    });
    const integration = new HttpLambdaIntegration('DemoIntegration', this.fn, { payloadFormatVersion: apigw.PayloadFormatVersion.VERSION_2_0 });
    for (const path of ['/api/v1/{proxy+}', '/demo/v1/{proxy+}']) this.api.addRoutes({ path, methods: [apigw.HttpMethod.ANY], integration });
    const stage = new apigw.HttpStage(this, 'DemoStage', { httpApi: this.api, stageName: '$default', autoDeploy: true, throttle: props.throttle });

    // Console bucket + CloudFront in front of both the console and the API (same origin, so
    // the SameSite=Strict session cookie works and the API is never cached).
    const consoleBucket = new s3.Bucket(this, 'ConsoleBucket', { blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, encryption: s3.BucketEncryption.S3_MANAGED, removalPolicy: RemovalPolicy.DESTROY, autoDeleteObjects: true });
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'DemoSecurityHeaders', {
      responseHeadersPolicyName: `acp-${inst}-security`,
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: DEMO_CSP, override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
      },
    });
    // SPA routing without distribution-wide error rewrites (which would mask API 401/403/404).
    const spa = new cloudfront.Function(this, 'SpaRewrite', {
      code: cloudfront.FunctionCode.fromInline("function handler(e){var r=e.request;if(!/\\.[a-zA-Z0-9]+$/.test(r.uri)){r.uri='/index.html';}return r;}"),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
    });
    const apiOrigin = new origins.HttpOrigin(Fn.select(2, Fn.split('/', this.api.apiEndpoint)), { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY });
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: apiOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      // Forwards cookies, all query strings and viewer headers (Origin, x-acp-csrf) except Host.
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: headers,
    };
    const certificate = props.certificateArn ? acm.Certificate.fromCertificateArn(this, 'Cert', props.certificateArn) : undefined;
    this.distribution = new cloudfront.Distribution(this, 'DemoDistribution', {
      comment: `Agent Control Plane interactive demo (${inst})`,
      domainNames: props.domainName && certificate ? [props.domainName] : undefined,
      certificate,
      minimumProtocolVersion: certificate ? cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021 : undefined,
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(consoleBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        functionAssociations: [{ function: spa, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: { '/api/*': apiBehavior, '/demo/*': apiBehavior },
    });
    const haveConsole = existsSync(props.consoleAssetDir);
    const consoleSources = haveConsole ? [s3deploy.Source.asset(props.consoleAssetDir, { exclude: basePath ? ['config.json', 'index.html'] : ['config.json'] })] : [];
    // Path-prefix hosting: deploy index.html with its <base href> pointing at the public prefix.
    if (haveConsole && basePath) consoleSources.push(s3deploy.Source.data('index.html', rewriteConsoleBase(readFileSync(join(props.consoleAssetDir, 'index.html'), 'utf8'), basePath)));
    const consoleConfig = demoConsoleConfig(props.version, props.sourceCommit, basePath, props.publicOrigin);
    new s3deploy.BucketDeployment(this, 'DemoConsoleAssets', {
      destinationBucket: consoleBucket,
      sources: [...consoleSources, s3deploy.Source.jsonData('config.json', consoleConfig)],
      distribution: this.distribution,
      distributionPaths: ['/index.html', '/config.json'],
      prune: true,
    });

    // Alarms (operators subscribe an SNS topic; see the demo operations runbook).
    const alarmTopic = props.alarmTopicArn ? sns.Topic.fromTopicArn(this, 'AlarmTopic', props.alarmTopicArn) : undefined;
    const alarm = (id: string, metric: cloudwatch.IMetric, threshold: number, description: string) => {
      const a = new cloudwatch.Alarm(this, id, { metric, threshold, evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: description });
      if (alarmTopic) a.addAlarmAction(new cwActions.SnsAction(alarmTopic));
      return a;
    };
    alarm('LambdaErrors', this.fn.metricErrors({ period: Duration.minutes(5) }), 5, 'Demo API Lambda errors');
    alarm('LambdaThrottles', this.fn.metricThrottles({ period: Duration.minutes(5) }), 1, 'Demo API throttled (reserved concurrency reached)');
    alarm('LambdaDurationP95', this.fn.metricDuration({ period: Duration.minutes(5), statistic: 'p95' }), 10_000, 'Demo API p95 duration above 10 s');
    alarm('Api5xx', stage.metricServerError({ period: Duration.minutes(5) }), 10, 'Demo HTTP API 5xx responses');
    alarm('Api4xxSpike', stage.metricClientError({ period: Duration.minutes(5) }), 2000, 'Demo HTTP API 4xx spike (possible abuse or quota exhaustion)');

    const bundleHash = createHash('sha256').update(readFileSync(join(dir, 'index.mjs'))).digest('hex').slice(0, 16);
    const demoUrl = props.publicOrigin
      ? `${props.publicOrigin}${basePath}/`
      : props.domainName
        ? `https://${props.domainName}${basePath}/`
        : `https://${this.distribution.distributionDomainName}${basePath}/`;
    new CfnOutput(this, 'DemoUrl', { value: demoUrl, description: basePath ? `Public demo URL; with publicBasePath the outer distribution must strip ${basePath} before forwarding here` : 'Public demo URL' });
    new CfnOutput(this, 'DemoOriginDomainName', { value: this.distribution.distributionDomainName, description: 'Origin for an outer (website) distribution that serves the demo under publicBasePath' });
    new CfnOutput(this, 'DemoApiEndpoint', { value: this.api.apiEndpoint });
    new CfnOutput(this, 'DemoFunctionName', { value: this.fn.functionName });
    new CfnOutput(this, 'DemoRegistryTable', { value: this.tables.registry.tableName, description: 'Kill switch: put {pk:"DEMOCONTROL", sk:"META", disabled:true} here (takes effect within 30 s)' });
    new CfnOutput(this, 'DemoBundleSha256Prefix', { value: bundleHash });
  }
}
