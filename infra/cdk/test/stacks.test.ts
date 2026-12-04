// SPDX-License-Identifier: Apache-2.0
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { ROUTES, TABLE_NAMES } from '@acp/contracts';
import { buildStacks } from '../lib/app';
import { COGNITO_GROUPS } from '../lib/foundation-stack';
import { LAMBDA_ENTRIES } from '../lib/lambda-entries';

let foundation: Template;
let consoleT: Template;
let application: Template;

type Statement = { Effect: string; Action: string | string[]; Resource?: unknown; NotResource?: unknown; Condition?: unknown };
const actionsOf = (s: Statement) => (Array.isArray(s.Action) ? s.Action : [s.Action]);
const allowed = (stmts: Statement[]) => stmts.filter((s) => s.Effect === 'Allow').flatMap(actionsOf);
const functionName = (entry: string) => `acp-acp-${entry}`;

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
    const groups = Object.values(foundation.findResources('AWS::Cognito::UserPoolGroup')).map((g) => g.Properties.GroupName as string);
    expect(groups.sort()).toEqual([...COGNITO_GROUPS].sort());
    expect(groups).toHaveLength(6);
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
  it('generates exactly the contract routes, every one behind the Cognito JWT authorizer', () => {
    const routes = Object.values(application.findResources('AWS::ApiGatewayV2::Route'));
    expect(routes.map((r) => r.Properties.RouteKey as string).sort()).toEqual(ROUTES.map((r) => `${r.method} ${r.path}`).sort());
    for (const r of routes) {
      const key = r.Properties.RouteKey as string;
      expect(key.split(' ')[1]!.startsWith('/api/v1/'), key).toBe(true);
      expect(r.Properties.AuthorizationType, key).toBe('JWT');
      expect(r.Properties.AuthorizerId, key).toBeDefined();
    }
    application.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);
    application.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', { AuthorizerType: 'JWT', IdentitySource: ['$request.header.Authorization'] });
    // One integration per service: the management API and the reporting API.
    application.resourceCountIs('AWS::ApiGatewayV2::Integration', new Set(ROUTES.map((r) => r.service)).size);
  });
  it('Lambda functions are exactly the ACP control functions', () => {
    const fns = Object.values(application.findResources('AWS::Lambda::Function')).map((f) => f.Properties.FunctionName).filter(Boolean);
    expect(fns.sort()).toEqual(LAMBDA_ENTRIES.map((e) => functionName(e.name)).sort());
    expect(LAMBDA_ENTRIES.map((e) => e.name).sort()).toEqual(['aggregates', 'control-api', 'ops', 'reporting-api', 'seed']);
  });
  it('no function can reach a model, send email, read secrets, write IAM or change code', () => {
    const byFn = statementsByFunction(application);
    expect(Object.keys(byFn).sort()).toEqual(LAMBDA_ENTRIES.map((e) => e.name).sort());
    const forbidden = /^(bedrock|bedrock-[a-z-]+|ses|secretsmanager|ssm|kms|sqs|sns|states|ecs|sts):|^iam:(Create|Put|Update|Attach|Detach|Tag|Untag|Delete|PassRole|\*)|^lambda:(Create|Update|Publish|Invoke|Add|Put|Delete|\*)|^\*$/;
    for (const e of LAMBDA_ENTRIES) {
      const actions = allowed(byFn[e.name]!);
      expect(actions.length, e.name).toBeGreaterThan(0);
      expect(actions.filter((a) => forbidden.test(a)), e.name).toEqual([]);
      // Everything a function may do is state access, user administration or tracing.
      expect(actions.filter((a) => !/^(dynamodb|s3|cognito-idp|xray):/.test(a)), e.name).toEqual([]);
    }
  });
  it('only the management functions administer users or write configuration objects', () => {
    const byFn = statementsByFunction(application);
    for (const e of LAMBDA_ENTRIES) {
      const actions = allowed(byFn[e.name]!);
      const manages = ['control-api', 'ops', 'seed'].includes(e.name);
      expect(actions.some((a) => a.startsWith('cognito-idp:')), e.name).toBe(manages);
      expect(actions.some((a) => a === 's3:PutObject'), e.name).toBe(manages);
      expect(actions.filter((a) => /^s3:(Delete|PutBucket|\*)/.test(a)), e.name).toEqual([]);
      expect(actions.filter((a) => /^cognito-idp:(AdminDelete|AdminSetUserPassword|AdminUpdate|Create|Delete|Update|\*)/.test(a)), e.name).toEqual([]);
    }
  });
  it('audit table writes are append-only (PutItem without update/delete)', () => {
    const byFn = statementsByFunction(application);
    const writers: string[] = [];
    for (const [fn, stmts] of Object.entries(byFn)) {
      for (const s of stmts.filter((x) => JSON.stringify(x.Resource ?? '').includes('Tableaudit'))) {
        expect(actionsOf(s).filter((a) => /UpdateItem|DeleteItem|BatchWriteItem|\*/.test(a)), fn).toEqual([]);
        if (actionsOf(s).includes('dynamodb:PutItem')) writers.push(fn);
      }
    }
    expect(writers.sort()).toEqual(['control-api', 'ops', 'reporting-api', 'seed']);
  });
  it('the scheduled aggregator reads recorded activity and writes only rollups', () => {
    const stmts = statementsByFunction(application).aggregates!;
    const writes = stmts.filter((s) => actionsOf(s).some((a) => /^dynamodb:(PutItem|UpdateItem|DeleteItem)$/.test(a)));
    expect(writes).toHaveLength(1);
    expect(JSON.stringify(writes[0]!.Resource)).toContain('Tableaggregates');
  });
  it('contains no agent runtime, workflow engine, queue or agent code deployment capability (A31)', () => {
    const forbidden = [
      'AWS::ECS::Cluster', 'AWS::ECS::Service', 'AWS::ECS::TaskDefinition', 'AWS::Batch::JobQueue', 'AWS::Batch::ComputeEnvironment', 'AWS::StepFunctions::StateMachine',
      'AWS::CodeBuild::Project', 'AWS::EC2::Instance', 'AWS::BedrockAgentCore::Runtime', 'AWS::SQS::Queue', 'AWS::SNS::Topic', 'AWS::Lambda::EventSourceMapping',
      'AWS::Lambda::Url', 'AWS::IAM::ManagedPolicy', 'AWS::IAM::User', 'AWS::IAM::AccessKey', 'AWS::SecretsManager::Secret', 'AWS::SES::EmailIdentity', 'Custom::S3BucketNotifications',
    ];
    for (const t of [foundation, consoleT, application]) for (const type of forbidden) expect(Object.keys(t.findResources(type)), type).toEqual([]);
    // The application stack owns no bucket of its own: configuration and console buckets live in the other stacks.
    application.resourceCountIs('AWS::S3::Bucket', 0);
  });
  it('schedules only the rollup aggregation', () => {
    const rules = Object.values(application.findResources('AWS::Events::Rule'));
    expect(rules.map((r) => r.Properties.Name)).toEqual(['acp-acp-aggregation']);
    const rule = rules[0]!.Properties;
    expect(rule.ScheduleExpression).toBe('rate(5 minutes)');
    expect(rule.Targets).toHaveLength(1);
    expect(JSON.stringify(rule.Targets[0].Arn)).toContain('Fnaggregates');
    expect(JSON.parse(rule.Targets[0].Input as string)).toEqual({ days: 2 });
  });
  it('alarms on errors from both human API functions', () => {
    const alarms = Object.values(application.findResources('AWS::CloudWatch::Alarm')).map((a) => a.Properties.AlarmName as string);
    expect(alarms.sort()).toEqual(['acp-acp-control-api-errors', 'acp-acp-reporting-api-errors']);
  });
  it('functions receive only installation settings, never credentials', () => {
    for (const f of Object.values(application.findResources('AWS::Lambda::Function')).filter((x) => typeof x.Properties.FunctionName === 'string')) {
      const names = Object.keys(f.Properties.Environment.Variables as Record<string, unknown>);
      expect(names.filter((n) => /SECRET|PASSWORD|TOKEN|API_KEY|QUEUE|BEDROCK|SES_/i.test(n)), f.Properties.FunctionName as string).toEqual([]);
    }
  });
  it('exact CORS origin (no wildcard)', () => {
    const api = Object.values(application.findResources('AWS::ApiGatewayV2::Api'))[0]!;
    const origins = api.Properties.CorsConfiguration.AllowOrigins as unknown[];
    expect(origins).toHaveLength(1);
    expect(JSON.stringify(origins)).not.toContain('"*"');
    expect(api.Properties.CorsConfiguration.AllowCredentials).toBeUndefined();
  });
});
