import { beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { ROUTES, TABLE_NAMES } from '@acp/contracts';
import { buildStacks } from '../lib/app';
import { buildDemoStack } from '../lib/demo-app';
import { CONSOLE_BASE_PLACEHOLDER, DEMO_DENIED_ACTIONS, demoConsoleConfig, rewriteConsoleBase } from '../lib/demo-stack';
import { LAMBDA_ENTRIES } from '../lib/lambda-entries';

type Statement = { Effect: string; Action: string | string[]; Resource?: unknown };
const actions = (s: Statement) => (Array.isArray(s.Action) ? s.Action : [s.Action]);
let demo: Template;

beforeAll(() => {
  const lambdaDir = mkdtempSync(join(tmpdir(), 'acp-demo-lambdas-'));
  mkdirSync(join(lambdaDir, 'demo-api'));
  writeFileSync(join(lambdaDir, 'demo-api', 'index.mjs'), 'export const handler = async () => ({});\n');
  writeFileSync(join(lambdaDir, 'demo-api', 'demo-content.json'), '{}');
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = buildDemoStack(app, {
    installationName: 'acp',
    version: '0.1.0',
    sourceCommit: 'a'.repeat(40),
    lambdaDir,
    consoleAssetDir: join(lambdaDir, 'no-console'),
    allowedOrigins: ['https://demo.example.org'],
    reservedConcurrency: 20,
    throttle: { rateLimit: 50, burstLimit: 100 },
  });
  demo = Template.fromStack(stack);
});

describe('opt-in demo stack', () => {
  it('is named <name>-demo-app and uses acp-<name>-demo-* physical names', () => {
    const tables = demo.findResources('AWS::DynamoDB::Table');
    const names = Object.values(tables).map((t) => t.Properties.TableName).sort();
    expect(names).toEqual(TABLE_NAMES.map((t) => `acp-acp-demo-${t}`).sort());
  });
  it('enables TTL on every table and expires workspace blobs after a day', () => {
    for (const t of Object.values(demo.findResources('AWS::DynamoDB::Table'))) expect(t.Properties.TimeToLiveSpecification).toEqual({ AttributeName: 'ttl', Enabled: true });
    demo.hasResourceProperties('AWS::S3::Bucket', { LifecycleConfiguration: { Rules: Match.arrayWith([Match.objectLike({ Prefix: 'workspaces/', ExpirationInDays: 1, Status: 'Enabled' })]) } });
  });
  it('keeps the product\'s tables and query index, without the index used to erase hosted workspaces', () => {
    const expected: Record<string, string[]> = { registry: ['gsi1'], config: [], ledger: ['gsi1'], audit: ['gsi1'] };
    for (const t of Object.values(demo.findResources('AWS::DynamoDB::Table'))) {
      const logical = (t.Properties.TableName as string).replace('acp-acp-demo-', '');
      const indexes = ((t.Properties.GlobalSecondaryIndexes ?? []) as Array<{ IndexName: string }>).map((i) => i.IndexName);
      expect(indexes, logical).toEqual(expected[logical]);
      expect(t.DeletionPolicy, logical).toBe('Delete');
      expect(t.Properties.BillingMode, logical).toBe('PAY_PER_REQUEST');
    }
  });
  it('the demo API uses its own tables and workspace objects, with the store\'s actions only', () => {
    const statements = Object.values(demo.findResources('AWS::IAM::Policy')).flatMap((p) => p.Properties.PolicyDocument.Statement as Statement[]);
    const tables = statements.find((s) => actions(s).some((a) => a.startsWith('dynamodb:')))!;
    expect(actions(tables).sort()).toEqual(['dynamodb:BatchWriteItem', 'dynamodb:ConditionCheckItem', 'dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query']);
    for (const t of TABLE_NAMES) expect(JSON.stringify(tables.Resource)).toContain(`Table${t}`);
    const blobs = statements.filter((s) => s.Effect === 'Allow' && actions(s).some((a) => /^s3:(Get|Put)Object$/.test(a)) && JSON.stringify(s.Resource).includes('/workspaces/*'));
    expect(blobs).toHaveLength(1);
    expect(actions(blobs[0]!).sort()).toEqual(['s3:GetObject', 's3:PutObject']);
  });
  it('keeps the environment variable names the demo API reads', () => {
    const fn = Object.values(demo.findResources('AWS::Lambda::Function')).find((f) => f.Properties.FunctionName === 'acp-acp-demo-api')!;
    expect(Object.keys(fn.Properties.Environment.Variables as object).sort()).toEqual(
      ['ACP_DEMO_ALLOWED_ORIGINS', 'ACP_DEMO_BUCKET', 'ACP_DEMO_COOKIE_PATH', 'ACP_DEMO_DISABLED', 'ACP_DEMO_LIMITS', 'ACP_INSTALLATION_NAME', 'ACP_SOURCE_COMMIT', 'ACP_TABLE_PREFIX', 'ACP_VERSION', 'NODE_OPTIONS'],
    );
  });
  it('has no Cognito, no authorizers and only the demo routes', () => {
    expect(Object.keys(demo.findResources('AWS::Cognito::UserPool'))).toEqual([]);
    expect(Object.keys(demo.findResources('AWS::ApiGatewayV2::Authorizer'))).toEqual([]);
    const routes = Object.values(demo.findResources('AWS::ApiGatewayV2::Route')).map((r) => r.Properties.RouteKey).sort();
    expect(routes).toEqual(['ANY /api/v1/{proxy+}', 'ANY /demo/v1/{proxy+}']);
    expect(routes.some((r: string) => /useCase|deploy/.test(r))).toBe(false);
  });
  it('never allows Bedrock, SES, IAM, secrets or Lambda management anywhere, and explicitly denies them for the demo API', () => {
    const policies = Object.values(demo.findResources('AWS::IAM::Policy'));
    const statements = policies.flatMap((p) => p.Properties.PolicyDocument.Statement as Statement[]);
    for (const s of statements.filter((x) => x.Effect === 'Allow')) {
      for (const a of actions(s)) expect(a, JSON.stringify(s)).not.toMatch(/^(bedrock|bedrock-agentcore|ses|sesv2|iam|secretsmanager|sts|cognito-idp):/);
    }
    const deny = statements.find((s) => s.Effect === 'Deny');
    expect(deny).toBeDefined();
    expect(actions(deny!)).toEqual(expect.arrayContaining(DEMO_DENIED_ACTIONS));
    // Only one application Lambda (CDK helper functions for asset deployment aside).
    const fns = Object.values(demo.findResources('AWS::Lambda::Function')).filter((f) => typeof f.Properties.FunctionName === 'string');
    expect(fns.map((f) => f.Properties.FunctionName)).toEqual(['acp-acp-demo-api']);
  });
  it('bounds concurrency, throttles the API and keeps logs short', () => {
    demo.hasResourceProperties('AWS::Lambda::Function', { FunctionName: 'acp-acp-demo-api', ReservedConcurrentExecutions: 20, Environment: { Variables: Match.objectLike({ ACP_DEMO_ALLOWED_ORIGINS: 'https://demo.example.org', ACP_TABLE_PREFIX: 'acp-acp-demo-', ACP_SOURCE_COMMIT: 'a'.repeat(40) }) } });
    demo.hasResourceProperties('AWS::ApiGatewayV2::Stage', { DefaultRouteSettings: { ThrottlingRateLimit: 50, ThrottlingBurstLimit: 100 } });
    demo.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: 7 });
    expect(Object.keys(demo.findResources('AWS::CloudWatch::Alarm')).length).toBeGreaterThanOrEqual(4);
  });
  it('notifies an operator SNS topic from every alarm when one is supplied', () => {
    const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
    const lambdaDir = mkdtempSync(join(tmpdir(), 'acp-demo-lambdas-'));
    mkdirSync(join(lambdaDir, 'demo-api'));
    writeFileSync(join(lambdaDir, 'demo-api', 'index.mjs'), 'export const handler = async () => ({});\n');
    writeFileSync(join(lambdaDir, 'demo-api', 'demo-content.json'), '{}');
    const topic = 'arn:aws:sns:us-east-1:111111111111:acp-demo-alarms';
    const t = Template.fromStack(buildDemoStack(app, { installationName: 'acp', version: '0.1.0', lambdaDir, consoleAssetDir: join(lambdaDir, 'none'), allowedOrigins: [], reservedConcurrency: 5, throttle: { rateLimit: 5, burstLimit: 10 }, alarmTopicArn: topic }));
    const alarms = Object.values(t.findResources('AWS::CloudWatch::Alarm'));
    expect(alarms.length).toBeGreaterThanOrEqual(4);
    for (const a of alarms) expect(a.Properties.AlarmActions).toEqual([topic]);
  });
  it('serves the API through CloudFront without caching and forwards cookies and viewer headers', () => {
    const dist = Object.values(demo.findResources('AWS::CloudFront::Distribution'))[0]!.Properties.DistributionConfig;
    const api = (dist.CacheBehaviors as Array<Record<string, unknown>>).filter((b) => ['/api/*', '/demo/*'].includes(b.PathPattern as string));
    expect(api).toHaveLength(2);
    for (const b of api) {
      expect(b.CachePolicyId).toBe('4135ea2d-6df8-44a3-9df3-4b5a84be39ad'); // Managed-CachingDisabled
      expect(b.OriginRequestPolicyId).toBe('b689b0a8-53d0-40ab-baf2-68738e2966ac'); // Managed-AllViewerExceptHostHeader
      expect(b.AllowedMethods).toEqual(expect.arrayContaining(['POST', 'PUT', 'DELETE']));
    }
    expect(dist.CustomErrorResponses).toBeUndefined(); // API errors are never rewritten to index.html
  });
});

describe('path-prefix hosting (publicBasePath)', () => {
  const synthDemo = (extra: Record<string, unknown>, indexHtml = `<!doctype html><html><head>${CONSOLE_BASE_PLACEHOLDER}<script src="./assets/x.js"></script></head></html>`) => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-demo-prefix-'));
    mkdirSync(join(dir, 'demo-api'));
    writeFileSync(join(dir, 'demo-api', 'index.mjs'), 'export const handler = async () => ({});\n');
    writeFileSync(join(dir, 'demo-api', 'demo-content.json'), '{}');
    mkdirSync(join(dir, 'console'));
    writeFileSync(join(dir, 'console', 'index.html'), indexHtml);
    const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
    return Template.fromStack(
      buildDemoStack(app, {
        installationName: 'acp', version: '0.1.0', sourceCommit: 'b'.repeat(40), lambdaDir: dir, consoleAssetDir: join(dir, 'console'),
        allowedOrigins: ['https://site.example.org'], reservedConcurrency: 20, throttle: { rateLimit: 50, burstLimit: 100 }, ...extra,
      }),
    );
  };

  it('scopes the session cookie to the prefix and publishes the public URL and the origin domain', () => {
    const t = synthDemo({ publicBasePath: '/demo', publicOrigin: 'https://site.example.org' });
    t.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({ ACP_DEMO_COOKIE_PATH: '/demo', ACP_DEMO_ALLOWED_ORIGINS: 'https://site.example.org' }) } });
    const outputs = t.toJSON().Outputs as Record<string, { Value: unknown }>;
    expect(outputs.DemoUrl!.Value).toBe('https://site.example.org/demo/');
    expect(outputs.DemoOriginDomainName).toBeDefined();
    // config.json and the rewritten index.html are deployed as inline data sources alongside the asset.
    const deployment = Object.values(t.findResources('Custom::CDKBucketDeployment'))[0]!.Properties as { SourceObjectKeys: unknown[] };
    expect(deployment.SourceObjectKeys).toHaveLength(3);
    expect(demoConsoleConfig('0.1.0', undefined, '/demo')).toEqual({ mode: 'demo', apiUrl: '/demo', release: { version: '0.1.0', sourceCommit: null } });
    expect(demoConsoleConfig('0.1.0', undefined)).not.toHaveProperty('apiUrl');
    // The console's logo leads back to the website that hosts the demo.
    expect(demoConsoleConfig('0.1.0', undefined, '/demo', 'https://site.example.org')).toMatchObject({ homeUrl: 'https://site.example.org/' });
    expect(demoConsoleConfig('0.1.0', undefined, '/demo')).not.toHaveProperty('homeUrl');
  });

  it('defaults the cookie path to / without a prefix', () => {
    synthDemo({}).hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({ ACP_DEMO_COOKIE_PATH: '/' }) } });
  });

  it('rewrites only the console base placeholder and refuses builds without it', () => {
    expect(rewriteConsoleBase(`<head>${CONSOLE_BASE_PLACEHOLDER}</head>`, '/demo')).toBe('<head><base href="/demo/" /></head>');
    expect(() => synthDemo({ publicBasePath: '/demo' }, '<html><head></head></html>')).toThrow(/base href/);
    expect(() => rewriteConsoleBase(CONSOLE_BASE_PLACEHOLDER, '/demo/')).toThrow(/publicBasePath/);
    expect(() => synthDemo({ publicBasePath: 'demo' })).toThrow(/publicBasePath/);
    expect(() => synthDemo({ publicBasePath: '/demo', publicOrigin: 'https://other.example.org' })).toThrow(/allowedOrigins/);
  });
});

describe('customer installation is unchanged by the demo', () => {
  it('production stacks contain no demo function, routes or anonymous endpoints', () => {
    const lambdaDir = mkdtempSync(join(tmpdir(), 'acp-prod-lambdas-'));
    for (const e of LAMBDA_ENTRIES) {
      mkdirSync(join(lambdaDir, e.name));
      writeFileSync(join(lambdaDir, e.name, 'index.mjs'), 'export const handler = async () => ({});\n');
    }
    const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
    buildStacks(app, { installationName: 'acp', adminEmail: 'admin@example.org', stageLabel: 'prod', logRetentionDays: 30, lambdaDir, consoleAssetDir: join(lambdaDir, 'none'), version: '0.1.0' });
    const all = app.synth().stacks.map((s) => JSON.stringify(s.template)).join('\n');
    expect(all).not.toMatch(/demo-api|\/demo\/v1|ACP_DEMO_/);
    expect(LAMBDA_ENTRIES.map((e) => e.name as string)).not.toContain('demo-api');
    expect(ROUTES.some((r) => r.path.startsWith('/demo/'))).toBe(false);
  });
});
