import { beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { ROUTES, TABLE_NAMES } from '@acp/contracts';
import { buildStacks, REPO_ROOT } from '../lib/app';
import { LAMBDA_ENTRIES } from '../lib/lambda-entries';

let foundation: Template;
let consoleT: Template;
let application: Template;

type Statement = { Effect: string; Action: string | string[]; Resource?: unknown; NotResource?: unknown; Condition?: unknown };
const actionsOf = (s: Statement) => (Array.isArray(s.Action) ? s.Action : [s.Action]);

/** Maps function name → its role's policy statements. */
function statementsByFunction(t: Template): Record<string, Statement[]> {
  const out: Record<string, Statement[]> = {};
  const policies = t.findResources('AWS::IAM::Policy');
  for (const e of LAMBDA_ENTRIES) {
    if (!Object.keys(policies).length) break;
    const key = `Fn${e.name.replace(/-/g, '')}`;
    out[e.name] = Object.values(policies)
      .filter((p) => (p.Properties.Roles as Array<{ Ref: string }>).some((r) => r.Ref.startsWith(`${key}ServiceRole`)))
      .flatMap((p) => p.Properties.PolicyDocument.Statement as Statement[]);
  }
  return out;
}

beforeAll(() => {
  const lambdaDir = mkdtempSync(join(tmpdir(), 'acp-lambdas-'));
  for (const e of LAMBDA_ENTRIES) {
    mkdirSync(join(lambdaDir, e.name));
    writeFileSync(join(lambdaDir, e.name, 'index.mjs'), 'export const handler = async () => ({});\n');
    if (e.embedDefaults) writeFileSync(join(lambdaDir, e.name, 'defaults.json'), '{"documents":[]}');
  }
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stacks = buildStacks(app, {
    installationName: 'acp',
    stageLabel: 'prod',
    adminEmail: 'admin@example.org',
    logRetentionDays: 30,
    lambdaDir,
    consoleAssetDir: join(lambdaDir, 'no-console-build'),
    boundaryDocPath: join(REPO_ROOT, 'config', 'defaults', 'permissions-boundary.md'),
    version: '0.1.0-test',
  });
  foundation = Template.fromStack(stacks.foundation);
  consoleT = Template.fromStack(stacks.console);
  application = Template.fromStack(stacks.application);
});

describe('foundation stack', () => {
  it('creates retained on-demand tables with PITR on state tables', () => {
    const tables = foundation.findResources('AWS::DynamoDB::Table');
    expect(Object.keys(tables).length).toBe(TABLE_NAMES.length);
    for (const t of Object.values(tables)) {
      expect(t.DeletionPolicy).toBe('Retain');
      expect(t.Properties.BillingMode).toBe('PAY_PER_REQUEST');
      const name = t.Properties.TableName as string;
      expect(t.Properties.PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled).toBe(name !== 'acp-acp-aggregates');
    }
    foundation.hasResourceProperties('AWS::DynamoDB::Table', { TableName: 'acp-acp-runs', TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true } });
  });
  it('config bucket is private, versioned, retained and create-only', () => {
    foundation.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({ VersioningConfiguration: { Status: 'Enabled' }, PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true } }),
    });
    foundation.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Sid: 'DenyNonConditionalWrites', Effect: 'Deny', Condition: { Null: { 's3:if-none-match': 'true' } } })]) },
    });
  });
  it('user pool is admin-invite only with MFA required', () => {
    foundation.hasResourceProperties('AWS::Cognito::UserPool', { AdminCreateUserConfig: { AllowAdminCreateUserOnly: true }, MfaConfiguration: 'ON' });
    expect(Object.keys(foundation.findResources('AWS::Cognito::UserPoolGroup')).length).toBe(7);
  });
});

describe('console stack', () => {
  it('serves a private bucket through CloudFront OAC with security headers', () => {
    consoleT.hasResourceProperties('AWS::S3::Bucket', { PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true } });
    expect(Object.keys(consoleT.findResources('AWS::CloudFront::OriginAccessControl')).length).toBe(1);
    consoleT.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({ SecurityHeadersConfig: Match.objectLike({ FrameOptions: { FrameOption: 'DENY', Override: true } }) }),
    });
  });
  it('app client uses authorization code flow without a secret', () => {
    consoleT.hasResourceProperties('AWS::Cognito::UserPoolClient', { GenerateSecret: false, AllowedOAuthFlows: ['code'], AllowedOAuthFlowsUserPoolClient: true });
  });
  it('has no automation client unless asked for', () => {
    consoleT.resourceCountIs('AWS::Cognito::UserPoolClient', 1);
    expect(Object.keys(consoleT.findOutputs('AutomationClientId'))).toHaveLength(0);
    expect(JSON.stringify(application.toJSON())).not.toMatch(/ACP_AUTOMATION_CLIENT_ID/);
  });
});

describe('automation client (opt-in, for scripted test installations)', () => {
  let c: Template;
  let a: Template;
  beforeAll(() => {
    const lambdaDir = mkdtempSync(join(tmpdir(), 'acp-lambdas-'));
    for (const e of LAMBDA_ENTRIES) {
      mkdirSync(join(lambdaDir, e.name));
      writeFileSync(join(lambdaDir, e.name, 'index.mjs'), 'export const handler = async () => ({});\n');
      if (e.embedDefaults) writeFileSync(join(lambdaDir, e.name, 'defaults.json'), '{"documents":[]}');
    }
    const stacks = buildStacks(new App({ context: { 'aws:cdk:bundling-stacks': [] } }), {
      installationName: 'fleet',
      stageLabel: 'prod',
      logRetentionDays: 30,
      lambdaDir,
      consoleAssetDir: join(lambdaDir, 'no-console-build'),
      boundaryDocPath: join(REPO_ROOT, 'config', 'defaults', 'permissions-boundary.md'),
      version: '0.1.0-test',
      automationClient: true,
    });
    c = Template.fromStack(stacks.console);
    a = Template.fromStack(stacks.application);
  });
  it('allows only admin-initiated password sign-in, with no OAuth and no secret', () => {
    c.resourceCountIs('AWS::Cognito::UserPoolClient', 2);
    c.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      ClientName: 'acp-fleet-automation',
      GenerateSecret: false,
      ExplicitAuthFlows: Match.arrayEquals(['ALLOW_ADMIN_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']),
      AllowedOAuthFlowsUserPoolClient: false,
    });
    expect(Object.keys(c.findOutputs('AutomationClientId'))).toHaveLength(1);
  });
  it('the API accepts its tokens: JWT audience and Lambda environment', () => {
    const auth = Object.values(a.findResources('AWS::ApiGatewayV2::Authorizer'))[0]!;
    expect(auth.Properties.JwtConfiguration.Audience).toHaveLength(2);
    expect(JSON.stringify(a.toJSON())).toMatch(/ACP_AUTOMATION_CLIENT_ID/);
  });
});

describe('application stack', () => {
  it('generates one API route per contract route with the correct authorizer', () => {
    const routes = Object.values(application.findResources('AWS::ApiGatewayV2::Route'));
    expect(routes.length).toBe(ROUTES.length);
    for (const r of routes) {
      const key = r.Properties.RouteKey as string;
      const path = key.split(' ')[1]!;
      if (path.startsWith('/api/v1/')) expect(r.Properties.AuthorizationType, key).toBe('JWT');
      else if (path.startsWith('/agent/v1/') || path.startsWith('/deploy/v1/')) expect(r.Properties.AuthorizationType, key).toBe('AWS_IAM');
      else throw new Error(`unexpected route ${key}`);
    }
  });
  it('no ACP function can invoke a model; only maintenance reads the logging configuration', () => {
    const byFn = statementsByFunction(application);
    for (const e of LAMBDA_ENTRIES) if (e.name !== 'telemetry') expect(byFn[e.name]!.length, e.name).toBeGreaterThan(0);
    for (const [fn, stmts] of Object.entries(byFn)) {
      const invoke = stmts.some((s) => s.Effect === 'Allow' && actionsOf(s).some((a) => /^bedrock:(Invoke|Converse|\*)/.test(a)));
      expect(invoke, fn).toBe(false);
      const logCfg = stmts.some((s) => s.Effect === 'Allow' && actionsOf(s).some((a) => /^bedrock:.*Logging/.test(a)));
      expect(logCfg, fn).toBe(fn === 'model-permits-maintenance');
    }
  });
  it('creates the invocation-log bucket: Bedrock in this account may write; the reconciler reads it on object creation', () => {
    application.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Sid: 'AmazonBedrockLogsWrite', Effect: 'Allow', Principal: { Service: 'bedrock.amazonaws.com' }, Action: 's3:PutObject', Condition: Match.objectLike({ StringEquals: Match.objectLike({ 'aws:SourceAccount': Match.anyValue() }) }) })]) },
    });
    application.hasResourceProperties('AWS::S3::Bucket', { PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true }), OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] }, LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 90 })] } });
    expect(Object.keys(application.findResources('Custom::S3BucketNotifications')).length).toBe(1);
  });
  it('only the tool executor holds SES and connector secrets', () => {
    const byFn = statementsByFunction(application);
    for (const [fn, stmts] of Object.entries(byFn)) {
      const ses = stmts.some((s) => s.Effect === 'Allow' && actionsOf(s).some((a) => a.startsWith('ses:') || a.startsWith('secretsmanager:')));
      expect(ses, fn).toBe(fn === 'tool-gateway' || fn === 'tool-dispatch');
    }
  });
  it('only the IAM controller may write IAM, scoped to the workload path with a required boundary', () => {
    const byFn = statementsByFunction(application);
    for (const [fn, stmts] of Object.entries(byFn)) {
      const writes = stmts.some((s) => s.Effect === 'Allow' && actionsOf(s).some((a) => /^iam:(Create|Put|Update|Attach|Tag|Delete|PassRole)/.test(a)));
      expect(writes, fn).toBe(fn === 'iam-controller');
    }
    const ctl = byFn['iam-controller']!;
    const create = ctl.find((s) => actionsOf(s).includes('iam:CreateRole') && s.Effect === 'Allow')!;
    expect(JSON.stringify(create.Condition)).toContain('iam:PermissionsBoundary');
    expect(JSON.stringify(create.Resource)).toContain(':role/acp/acp/workloads/*');
    const deny = ctl.find((s) => s.Effect === 'Deny' && actionsOf(s).includes('iam:PassRole'))!;
    expect(deny).toBeDefined();
    expect(ctl.some((s) => s.Effect === 'Deny' && s.NotResource !== undefined)).toBe(true);
  });
  it('audit table writes are append-only (PutItem without update/delete)', () => {
    const byFn = statementsByFunction(application);
    for (const [fn, stmts] of Object.entries(byFn)) {
      for (const s of stmts.filter((x) => JSON.stringify(x.Resource ?? '').includes('Tableaudit'))) {
        expect(actionsOf(s).filter((a) => /UpdateItem|DeleteItem/.test(a)), fn).toEqual([]);
      }
    }
  });
  it('contains no agent runtime, workflow engine or agent code deployment capability (A31)', () => {
    const forbidden = ['AWS::ECS::Cluster', 'AWS::ECS::Service', 'AWS::ECS::TaskDefinition', 'AWS::Batch::JobQueue', 'AWS::Batch::ComputeEnvironment', 'AWS::StepFunctions::StateMachine', 'AWS::CodeBuild::Project', 'AWS::EC2::Instance', 'AWS::BedrockAgentCore::Runtime'];
    for (const t of [foundation, consoleT, application]) for (const type of forbidden) expect(Object.keys(t.findResources(type)), type).toEqual([]);
    for (const stmts of Object.values(statementsByFunction(application))) {
      for (const s of stmts.filter((x) => x.Effect === 'Allow')) {
        expect(actionsOf(s).filter((a) => /^lambda:(CreateFunction|UpdateFunctionCode|UpdateFunctionConfiguration|PublishVersion|UpdateAlias)|^iam:PassRole|^ecs:|^states:StartExecution/.test(a))).toEqual([]);
      }
    }
    // Lambda functions are exactly the ACP control functions (plus CDK framework helpers).
    const fns = Object.values(application.findResources('AWS::Lambda::Function')).map((f) => f.Properties.FunctionName).filter(Boolean);
    expect(fns.sort()).toEqual(LAMBDA_ENTRIES.map((e) => (e.name === 'ops' ? 'acp-acp-ops' : `acp-acp-${e.name}`)).sort());
  });
  it('creates the workload boundary: async/batch inference denied, synchronous invocation capped to model resources', () => {
    application.hasResourceProperties('AWS::IAM::ManagedPolicy', {
      ManagedPolicyName: 'acp-acp-workload-boundary',
      Path: '/acp/acp/',
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Sid: 'CeilingBedrockInvoke', Effect: 'Allow', Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'] }),
          Match.objectLike({ Sid: 'DenyDirectInference', Effect: 'Deny', Action: Match.arrayWith(['bedrock:CreateModelInvocationJob', 'bedrock:CallWithBearerToken', 'bedrock-mantle:*']) }),
          // CloudFormation renders one-element lists as scalars; asynchronous invocation is denied by resource.
          Match.objectLike({ Sid: 'DenyAsyncInference', Effect: 'Deny', Action: 'bedrock:InvokeModel', Resource: { 'Fn::Join': ['', Match.arrayWith([Match.stringLikeRegexp(':bedrock:\\*:\\*:async-invoke/\\*$')])] } }),
        ]),
      },
    });
  });
  it('queues have DLQs and consumers report partial batch failures', () => {
    application.hasResourceProperties('AWS::SQS::Queue', { QueueName: 'acp-acp-approvals', RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }) });
    application.hasResourceProperties('AWS::Lambda::EventSourceMapping', { FunctionResponseTypes: ['ReportBatchItemFailures'] });
    expect(Object.keys(application.findResources('AWS::CloudWatch::Alarm')).length).toBeGreaterThanOrEqual(2);
  });
  it('schedules only ACP control transactions', () => {
    const rules = Object.values(application.findResources('AWS::Events::Rule')).map((r) => r.Properties.Name);
    expect(rules.sort()).toEqual(['acp-acp-aggregation', 'acp-acp-approvalmaintenance', 'acp-acp-iamreconcile', 'acp-acp-modelpermitmaintenance', 'acp-acp-staleruns']);
  });
  it('exact CORS origin (no wildcard)', () => {
    const api = Object.values(application.findResources('AWS::ApiGatewayV2::Api'))[0]!;
    expect(JSON.stringify(api.Properties.CorsConfiguration.AllowOrigins)).not.toContain('"*"');
  });
});
