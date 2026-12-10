// SPDX-License-Identifier: Apache-2.0
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AGENT_SWITCH_OFF_SID, INDEX_NAMES, ROUTES, TABLE_NAMES, WORKSPACE_HEADER, agentsFunctionName, opsFunctionName } from '@acp/contracts';
import { buildStacks, optionsFromContext, type AcpAppOptions } from '../lib/app';
import { AGENT_ACTIONS, TABLE_ACCESS, functionName } from '../lib/application-stack';
import { TABLE_INDEXES } from '../lib/foundation-stack';
import { SIGN_IN_STYLE } from '../lib/sign-in-style';
import { AGENT_FUNCTIONS, LAMBDA_ENTRIES, MESSAGES_ENTRY, type FunctionKey } from '../lib/lambda-entries';

let foundation: Template;
let consoleT: Template;
let application: Template;

type Statement = { Sid?: string; Effect: string; Action: string | string[]; Resource?: unknown; NotResource?: unknown; Condition?: unknown };
const actionsOf = (s: Statement) => (Array.isArray(s.Action) ? s.Action : [s.Action]);
const allowed = (stmts: Statement[]) => stmts.filter((s) => s.Effect === 'Allow').flatMap(actionsOf);
const KEYS = LAMBDA_ENTRIES.map((e) => e.name);
/** The functions that hold the installation's data. The agents function holds none. */
const DATA_KEYS = KEYS.filter((k) => k !== 'agents');
const onTable = (stmts: Statement[], table: string) => stmts.filter((s) => JSON.stringify(s.Resource ?? '').includes(`Table${table}`));
const tableActions = (stmts: Statement[], table: string) => allowed(onTable(stmts, table)).sort();
const DELETES = /^dynamodb:(DeleteItem|BatchWriteItem)$/;

/** Maps function key → its role's policy statements. */
function statementsByFunction(t: Template): Record<FunctionKey, Statement[]> {
  const out = {} as Record<FunctionKey, Statement[]>;
  const policies = Object.values(t.findResources('AWS::IAM::Policy'));
  for (const key of KEYS) {
    out[key] = policies
      .filter((p) => (p.Properties.Roles as Array<{ Ref: string }>).some((r) => r.Ref.startsWith(`Fn${key.replace(/-/g, '')}ServiceRole`)))
      .flatMap((p) => p.Properties.PolicyDocument.Statement as Statement[]);
  }
  return out;
}

function fakeLambdaDir(): string {
  const lambdaDir = mkdtempSync(join(tmpdir(), 'acp-lambdas-'));
  for (const e of [...LAMBDA_ENTRIES, MESSAGES_ENTRY]) {
    mkdirSync(join(lambdaDir, e.name));
    writeFileSync(join(lambdaDir, e.name, 'index.mjs'), 'export const handler = async () => ({});\n');
  }
  return lambdaDir;
}

function synth(extra: Partial<AcpAppOptions> = {}) {
  const lambdaDir = fakeLambdaDir();
  const stacks = buildStacks(new App({ context: { 'aws:cdk:bundling-stacks': [] } }), {
    installationName: 'acp',
    adminEmail: 'admin@example.org',
    stageLabel: 'prod',
    logRetentionDays: 30,
    lambdaDir,
    consoleAssetDir: join(lambdaDir, 'no-console-build'),
    version: '0.1.0-test',
    ...extra,
  });
  return { foundation: Template.fromStack(stacks.foundation), console: Template.fromStack(stacks.console), application: Template.fromStack(stacks.application) };
}

beforeAll(() => {
  const t = synth();
  foundation = t.foundation;
  consoleT = t.console;
  application = t.application;
});

describe('foundation stack: tables', () => {
  it('creates exactly the four tables, retained, on demand, encrypted, with point-in-time recovery and no TTL', () => {
    const tables = Object.values(foundation.findResources('AWS::DynamoDB::Table'));
    expect(tables.map((t) => t.Properties.TableName as string).sort()).toEqual(TABLE_NAMES.map((t) => `acp-acp-${t}`).sort());
    expect([...TABLE_NAMES].sort()).toEqual(['audit', 'config', 'ledger', 'registry']);
    for (const t of tables) {
      const name = t.Properties.TableName as string;
      expect(t.DeletionPolicy, name).toBe('Retain');
      expect(t.UpdateReplacePolicy, name).toBe('Retain');
      expect(t.Properties.BillingMode, name).toBe('PAY_PER_REQUEST');
      expect(t.Properties.SSESpecification, name).toEqual({ SSEEnabled: true });
      expect(t.Properties.PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled, name).toBe(true);
      expect(t.Properties.TimeToLiveSpecification, name).toBeUndefined();
      expect(t.Properties.KeySchema, name).toEqual([{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }]);
    }
  });
  it('indexes: gsi1 only where the core queries it, and the workspace index on every table', () => {
    expect(TABLE_INDEXES).toEqual({ registry: ['gsi1', 'ws'], config: ['ws'], ledger: ['gsi1', 'ws'], audit: ['gsi1', 'ws'] });
    expect(INDEX_NAMES).toEqual({ gsi1: 'gsi1', ws: 'workspace' });
    for (const t of Object.values(foundation.findResources('AWS::DynamoDB::Table'))) {
      const logical = (t.Properties.TableName as string).replace('acp-acp-', '') as keyof typeof TABLE_INDEXES;
      const indexes = t.Properties.GlobalSecondaryIndexes as Array<{ IndexName: string; KeySchema: unknown; Projection: { ProjectionType: string } }>;
      expect(indexes.map((i) => i.IndexName).sort(), logical).toEqual(TABLE_INDEXES[logical].map((i) => INDEX_NAMES[i]).sort());
      // DynamoDB refuses index names shorter than three characters.
      for (const i of indexes) expect(i.IndexName, logical).toMatch(/^[a-zA-Z0-9_.-]{3,255}$/);
      const ws = indexes.find((i) => i.IndexName === 'workspace')!;
      expect(ws.KeySchema, logical).toEqual([{ AttributeName: 'wspk', KeyType: 'HASH' }, { AttributeName: 'wssk', KeyType: 'RANGE' }]);
      expect(ws.Projection.ProjectionType, logical).toBe('KEYS_ONLY');
      const gsi1 = indexes.find((i) => i.IndexName === 'gsi1');
      if (gsi1) {
        expect(gsi1.KeySchema, logical).toEqual([{ AttributeName: 'gsi1pk', KeyType: 'HASH' }, { AttributeName: 'gsi1sk', KeyType: 'RANGE' }]);
        expect(gsi1.Projection.ProjectionType, logical).toBe('ALL');
      }
      // Only string key attributes are declared, each used by the table or one of its indexes.
      const declared = (t.Properties.AttributeDefinitions as Array<{ AttributeName: string; AttributeType: string }>).map((a) => `${a.AttributeName}:${a.AttributeType}`).sort();
      expect(declared, logical).toEqual(['pk', 'sk', ...TABLE_INDEXES[logical].flatMap((i) => [`${i}pk`, `${i}sk`])].map((a) => `${a}:S`).sort());
    }
  });
  it('documents bucket is private, versioned, retained and create-only', () => {
    foundation.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({ VersioningConfiguration: { Status: 'Enabled' }, PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true } }),
    });
    foundation.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Sid: 'DenyNonConditionalWrites', Effect: 'Deny', Condition: { Null: { 's3:if-none-match': 'true' } } })]) },
    });
  });
});

describe('foundation stack: sign-in', () => {
  it('nobody can sign themselves up: a stranger who finds the sign-in page cannot make an account', () => {
    foundation.resourceCountIs('AWS::Cognito::UserPool', 1);
    foundation.hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({
        AdminCreateUserConfig: Match.objectLike({ AllowAdminCreateUserOnly: true }),
        UsernameAttributes: ['email'],
        AutoVerifiedAttributes: ['email'],
        VerificationMessageTemplate: Match.objectLike({ DefaultEmailOption: 'CONFIRM_WITH_CODE' }),
        AccountRecoverySetting: { RecoveryMechanisms: [{ Name: 'verified_email', Priority: 1 }] },
        DeletionProtection: 'ACTIVE',
      }),
    });
  });
  it('an invited person is emailed a temporary password by Cognito, good for 7 days, and nobody is created by the template', () => {
    const pool = Object.values(foundation.findResources('AWS::Cognito::UserPool'))[0]!.Properties;
    const invite = pool.AdminCreateUserConfig.InviteMessageTemplate as { EmailSubject: string; EmailMessage: string };
    expect(invite.EmailSubject).toMatch(/invited/);
    expect(invite.EmailMessage).toContain('{username}');
    expect(invite.EmailMessage).toContain('{####}');
    expect(invite.EmailMessage).toMatch(/person who invited you has the address/);
    expect(invite.EmailMessage).toContain('7 days');
    expect(pool.Policies.PasswordPolicy.TemporaryPasswordValidityDays).toBe(7);
    // The stored templates are within Cognito's limits, and fetch nothing when opened: no image, no script, no logo.
    const code = pool.VerificationMessageTemplate as { EmailSubject: string; EmailMessage: string };
    expect(code.EmailMessage).toContain('{####}');
    for (const m of [invite, code]) {
      expect(m.EmailSubject.length).toBeLessThanOrEqual(140);
      expect(m.EmailMessage.length).toBeLessThanOrEqual(20_000);
      expect(m.EmailMessage).not.toMatch(/<img|<script|<link|url\(/i);
    }
    // The stored invitation has a "Sign in" button when the console has its own domain: the address is known then.
    expect(invite.EmailMessage).not.toMatch(/<a /);
    const custom = synth({ domainName: 'register.example.org', certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/abc' }).foundation;
    const message = Object.values(custom.findResources('AWS::Cognito::UserPool'))[0]!.Properties.AdminCreateUserConfig.InviteMessageTemplate.EmailMessage as string;
    expect(message).toMatch(/<a href="https:\/\/register\.example\.org"[^>]*>Sign in<\/a>/);
    // Accounts are made at run time, by invitation: no user is declared in any template, and the admin address is not in the pool's.
    for (const t of [foundation, consoleT, application]) t.resourceCountIs('AWS::Cognito::UserPoolUser', 0);
    expect(JSON.stringify(foundation.toJSON())).not.toContain('admin@example.org');
  });
  it('Cognito asks one function for the words of each email, and that function can do nothing else', () => {
    const pool = Object.values(foundation.findResources('AWS::Cognito::UserPool'))[0]!.Properties;
    // Only the words of a message: no trigger that could let someone in, change a token or see a password.
    expect(Object.keys(pool.LambdaConfig as object)).toEqual(['CustomMessage']);
    foundation.resourceCountIs('AWS::Lambda::Function', 1);
    const fn = Object.values(foundation.findResources('AWS::Lambda::Function'))[0]!.Properties;
    expect(fn.FunctionName).toBe('acp-acp-messages');
    expect(fn.Timeout).toBeLessThanOrEqual(5);
    // Told nothing, unless the console has its own domain; and its role is given no policy at all beyond its own log.
    expect(fn.Environment).toBeUndefined();
    foundation.resourceCountIs('AWS::IAM::Policy', 0);
    const roles = Object.values(foundation.findResources('AWS::IAM::Role'));
    expect(roles).toHaveLength(1);
    expect(JSON.stringify(roles[0]!.Properties.ManagedPolicyArns)).toMatch(/AWSLambdaBasicExecutionRole/);
    expect(roles[0]!.Properties.ManagedPolicyArns).toHaveLength(1);
    expect(roles[0]!.Properties.Policies).toBeUndefined();
    // Only this user pool may call it.
    foundation.hasResourceProperties('AWS::Lambda::Permission', { Action: 'lambda:InvokeFunction', Principal: 'cognito-idp.amazonaws.com', SourceArn: Match.anyValue() });
    foundation.resourceCountIs('AWS::Lambda::Permission', 1);
    const custom = synth({ domainName: 'register.example.org', certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/abc' }).foundation;
    expect(Object.values(custom.findResources('AWS::Lambda::Function'))[0]!.Properties.Environment.Variables).toEqual({ ACP_CONSOLE_ADDRESS: 'https://register.example.org' });
  });
  it('the sign-in pages are Cognito\'s newer ones, in the product\'s colours and with no logo or image', () => {
    foundation.hasResourceProperties('AWS::Cognito::UserPool', { UserPoolTier: 'ESSENTIALS' });
    foundation.hasResourceProperties('AWS::Cognito::UserPoolDomain', { ManagedLoginVersion: 2 });
    consoleT.resourceCountIs('AWS::Cognito::ManagedLoginBranding', 1);
    const style = Object.values(consoleT.findResources('AWS::Cognito::ManagedLoginBranding'))[0]!.Properties;
    expect(style.ClientId).toEqual({ Ref: Object.keys(consoleT.findResources('AWS::Cognito::UserPoolClient'))[0] });
    expect(style.UseCognitoProvidedValues).toBeUndefined();
    expect(style.Assets).toBeUndefined();
    const settings = style.Settings as typeof SIGN_IN_STYLE;
    expect(settings.components.primaryButton.lightMode.defaults).toEqual({ backgroundColor: '2459f5ff', textColor: 'ffffffff' });
    expect(settings.components.form.logo.enabled).toBe(false);
    expect(settings.categories.global.pageHeader.enabled).toBe(false);
    expect(settings.categories.global.pageFooter.enabled).toBe(false);
    expect(settings.components.pageBackground.image.enabled).toBe(false);
    // Every colour is eight hexadecimal digits, as Cognito wants them.
    const colours: string[] = [];
    JSON.stringify(settings, (k, v) => (/color$/i.test(k) && typeof v === 'string' ? (colours.push(v), v) : v));
    expect(colours.length).toBeGreaterThan(60);
    for (const colour of colours) expect(colour).toMatch(/^[0-9a-f]{8}$/);
  });
  it('has no groups: roles are the product\'s own data', () => {
    for (const t of [foundation, consoleT, application]) t.resourceCountIs('AWS::Cognito::UserPoolGroup', 0);
    expect(JSON.stringify(foundation.toJSON())).not.toMatch(/acp-administrators|acp-owners/);
  });
  it('passwords need 12 characters with mixed case and a digit, and no symbol', () => {
    foundation.hasResourceProperties('AWS::Cognito::UserPool', {
      Policies: { PasswordPolicy: Match.objectLike({ MinimumLength: 12, RequireLowercase: true, RequireUppercase: true, RequireNumbers: true, RequireSymbols: false }) },
    });
  });
  it('second factor is optional by default, authenticator app only, and can be made required', () => {
    foundation.hasResourceProperties('AWS::Cognito::UserPool', { MfaConfiguration: 'OPTIONAL', EnabledMfas: ['SOFTWARE_TOKEN_MFA'] });
    synth({ mfa: 'optional' }).foundation.hasResourceProperties('AWS::Cognito::UserPool', { MfaConfiguration: 'OPTIONAL' });
    synth({ mfa: 'required' }).foundation.hasResourceProperties('AWS::Cognito::UserPool', { MfaConfiguration: 'ON', EnabledMfas: ['SOFTWARE_TOKEN_MFA'] });
    const pool = Object.values(foundation.findResources('AWS::Cognito::UserPool'))[0]!.Properties;
    expect(pool.SmsConfiguration).toBeUndefined();
  });
  it('sends email with the Cognito built-in sender unless an SES address is given', () => {
    const pool = Object.values(foundation.findResources('AWS::Cognito::UserPool'))[0]!.Properties;
    expect(pool.EmailConfiguration?.EmailSendingAccount ?? 'COGNITO_DEFAULT').toBe('COGNITO_DEFAULT');
    const ses = synth({ sesFromEmail: 'no-reply@example.org', sesRegion: 'eu-west-1' }).foundation;
    ses.hasResourceProperties('AWS::Cognito::UserPool', { EmailConfiguration: Match.objectLike({ EmailSendingAccount: 'DEVELOPER', From: 'no-reply@example.org' }) });
    // The address must already be verified in SES: the stack creates no identity.
    ses.resourceCountIs('AWS::SES::EmailIdentity', 0);
  });
  it('keeps the hosted sign-in domain', () => {
    foundation.resourceCountIs('AWS::Cognito::UserPoolDomain', 1);
    expect(Object.keys(foundation.findOutputs('CognitoDomain'))).toHaveLength(1);
  });
});

describe('deployment switches (CDK context)', () => {
  const options = (context: Record<string, string>) => optionsFromContext(new App({ context: { adminEmail: 'admin@example.org', ...context } }));
  it('defaults: optional second factor, built-in email sender, no automation client', () => {
    const o = options({});
    expect(o).toMatchObject({ installationName: 'acp', adminEmail: 'admin@example.org', stageLabel: 'prod', mfa: 'optional', logRetentionDays: 30 });
    expect(o.sesFromEmail).toBeUndefined();
    expect(o.domainName).toBeUndefined();
  });
  it('must be told who the first administrator is: there is no installing for nobody', () => {
    expect(() => optionsFromContext(new App({ context: {} }))).toThrow(/adminEmail is required/);
    expect(() => options({ adminEmail: '  ' })).toThrow(/adminEmail is required/);
    expect(() => options({ adminEmail: 'everyone' })).toThrow(/not a valid email address/);
    expect(options({ adminEmail: ' Head.Of.IT@Example.org ' }).adminEmail).toBe('head.of.it@example.org');
  });
  it('takes a console domain only together with its certificate', () => {
    expect(options({ domainName: 'register.example.org', certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/abc' })).toMatchObject({ domainName: 'register.example.org' });
    expect(() => options({ domainName: 'register.example.org' })).toThrow(/domainName and certificateArn/);
    expect(() => options({ certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/abc' })).toThrow(/domainName and certificateArn/);
  });
  it('accepts mfa=required and an SES sender, and rejects anything else', () => {
    expect(options({ mfa: 'required' }).mfa).toBe('required');
    expect(options({ sesFromEmail: 'no-reply@example.org', sesRegion: 'eu-west-1' })).toMatchObject({ sesFromEmail: 'no-reply@example.org', sesRegion: 'eu-west-1' });
    expect(() => options({ mfa: 'off' })).toThrow(/mfa must be optional or required/);
    expect(() => options({ sesFromEmail: 'not-an-address' })).toThrow(/sesFromEmail/);
    expect(() => options({ sesRegion: 'eu-west-1' })).toThrow(/sesRegion/);
  });
  it('refuses a setting that does not exist instead of ignoring it', () => {
    expect(() => options({ existingUserPoolId: 'pool' })).toThrow(/existingUserPoolId/);
  });
  it('AWS agents: switching is on unless turned down, in the region installed in unless others are named', () => {
    expect(options({})).toMatchObject({ agentControl: 'full' });
    expect(options({}).agentRegions).toBeUndefined();
    expect(options({}).agentTag).toBeUndefined();
    expect(options({ agentControl: 'read-only', agentRegions: 'eu-west-1, us-east-1,eu-west-1' })).toMatchObject({ agentControl: 'read-only', agentRegions: ['eu-west-1', 'us-east-1'] });
    expect(options({ agentControl: 'off' }).agentControl).toBe('off');
    expect(options({ agentTag: 'acp-switch=allowed' }).agentTag).toEqual({ key: 'acp-switch', value: 'allowed' });
    expect(() => options({ agentControl: 'everything' })).toThrow(/agentControl must be full, read-only or off/);
    expect(() => options({ agentRegions: 'eu-west-1,*' })).toThrow(/agentRegions/);
    expect(() => options({ agentRegions: 'Europe' })).toThrow(/agentRegions/);
    expect(() => options({ agentRegions: Array.from('abcdefghijk', (c) => `${c}u-west-1`).join(',') })).toThrow(/at most 10/);
    expect(() => options({ agentTag: 'no-value' })).toThrow(/agentTag must be key=value/);
    expect(() => options({ agentTag: 'aws:created-by=someone' })).toThrow(/agentTag must be key=value/);
    // A tag limits switching, so it means nothing without switching; regions mean nothing without a connection.
    expect(() => options({ agentControl: 'read-only', agentTag: 'acp-switch=allowed' })).toThrow(/only used with agentControl=full/);
    expect(() => options({ agentControl: 'off', agentRegions: 'eu-west-1' })).toThrow(/not used with agentControl=off/);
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
  it('app client uses authorization code flow without a secret and does not reveal who has an account', () => {
    consoleT.hasResourceProperties('AWS::Cognito::UserPoolClient', { GenerateSecret: false, AllowedOAuthFlows: ['code'], AllowedOAuthFlowsUserPoolClient: true, PreventUserExistenceErrors: 'ENABLED' });
  });
  it('has one app client, for the console', () => {
    consoleT.resourceCountIs('AWS::Cognito::UserPoolClient', 1);
  });
});

describe('application stack: API', () => {
  it('generates exactly the contract routes, every one behind the Cognito JWT authorizer and served by the one API function', () => {
    const routes = Object.values(application.findResources('AWS::ApiGatewayV2::Route'));
    expect(routes.map((r) => r.Properties.RouteKey as string).sort()).toEqual(ROUTES.map((r) => `${r.method} ${r.path}`).sort());
    expect(routes.length).toBeGreaterThan(0);
    const targets = new Set<string>();
    for (const r of routes) {
      const key = r.Properties.RouteKey as string;
      expect(key.split(' ')[1]!.startsWith('/api/v1/'), key).toBe(true);
      expect(r.Properties.AuthorizationType, key).toBe('JWT');
      expect(r.Properties.AuthorizerId, key).toBeDefined();
      targets.add(JSON.stringify(r.Properties.Target));
    }
    expect(targets.size).toBe(1);
    application.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);
    application.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', { AuthorizerType: 'JWT', IdentitySource: ['$request.header.Authorization'] });
    application.resourceCountIs('AWS::ApiGatewayV2::Integration', 1);
    const integration = Object.values(application.findResources('AWS::ApiGatewayV2::Integration'))[0]!;
    expect(JSON.stringify(integration.Properties.IntegrationUri)).toContain('Fnapi');
  });
  it('exact CORS origin (no wildcard), and the browser may send the workspace header', () => {
    const cors = Object.values(application.findResources('AWS::ApiGatewayV2::Api'))[0]!.Properties.CorsConfiguration;
    expect(cors.AllowOrigins).toHaveLength(1);
    expect(JSON.stringify(cors.AllowOrigins)).not.toContain('"*"');
    expect(cors.AllowCredentials).toBeUndefined();
    expect(cors.AllowHeaders).toEqual(['authorization', 'content-type', WORKSPACE_HEADER]);
  });
  it('only API Gateway and the schedules may invoke a function; the AWS administrator’s function and the agents function have no trigger at all', () => {
    const permissions = Object.values(application.findResources('AWS::Lambda::Permission')).map((p) => `${p.Properties.Principal as string} → ${JSON.stringify(p.Properties.FunctionName).match(/Fn[a-z]+/)?.[0] ?? '?'}`);
    expect([...new Set(permissions)].sort()).toEqual(['apigateway.amazonaws.com → Fnapi', 'events.amazonaws.com → Fnagentsync', 'events.amazonaws.com → Fnhousekeeping']);
    application.resourceCountIs('AWS::Lambda::Url', 0);
  });
  it('lets the API call its function with one permission, however many routes there are', () => {
    // AWS keeps a function's permissions in one policy of at most 20,480 bytes. One statement per route went
    // past that, and the install would have failed at this function.
    const forApi = Object.values(application.findResources('AWS::Lambda::Permission')).filter((p) => p.Properties.Principal === 'apigateway.amazonaws.com');
    expect(forApi).toHaveLength(1);
    const source = JSON.stringify(forApi[0]!.Properties.SourceArn);
    expect(source).toContain(':execute-api:');
    expect(source).toContain('/*/*/api/*');
    expect(JSON.stringify(forApi[0]!.Properties.FunctionName)).toContain('Fnapi');
  });
});

describe('application stack: functions', () => {
  it('deploys exactly the API, AWS administrator and housekeeping functions, and the two for AWS agents', () => {
    const fns = Object.values(application.findResources('AWS::Lambda::Function')).map((f) => f.Properties.FunctionName).filter(Boolean);
    expect(fns.sort()).toEqual(['acp-acp-agent-sync', 'acp-acp-agents', 'acp-acp-api', 'acp-acp-housekeeping', 'acp-acp-ops']);
    expect(KEYS.map((k) => functionName('acp', k)).sort()).toEqual(fns);
    expect(functionName('acp', 'ops')).toBe(opsFunctionName('acp'));
    expect(functionName('acp', 'agents')).toBe(agentsFunctionName('acp'));
    expect(LAMBDA_ENTRIES.map((e) => e.entry)).toEqual(['services/api/src/index.ts', 'services/api/src/ops.ts', 'services/api/src/housekeeping.ts', 'services/api/src/agents.ts', 'services/api/src/agent-sync.ts']);
    expect(AGENT_FUNCTIONS).toEqual(['agents', 'agent-sync']);
  });
  it('logs go with the stack, so that a retried install or installing again after an uninstall is not blocked by a leftover name', () => {
    const groups = Object.values(application.findResources('AWS::Logs::LogGroup'));
    expect(groups.length).toBeGreaterThanOrEqual(4);
    for (const g of groups) expect(g.DeletionPolicy).toBe('Delete');
    expect(Object.values(consoleT.findResources('AWS::CloudFront::Distribution'))).toHaveLength(1);
    consoleT.hasOutput('DistributionDomainName', {});
  });
  it('functions receive only installation settings, never credentials; every one is told who the first administrator is', () => {
    const env: Record<string, string[]> = {};
    for (const f of Object.values(application.findResources('AWS::Lambda::Function')).filter((x) => typeof x.Properties.FunctionName === 'string')) {
      const names = Object.keys(f.Properties.Environment.Variables as Record<string, unknown>).sort();
      expect(names.filter((n) => /SECRET|PASSWORD|TOKEN|API_KEY|QUEUE|BEDROCK|SES_|MODEL/i.test(n)), f.Properties.FunctionName as string).toEqual([]);
      env[f.Properties.FunctionName as string] = names;
    }
    const state = ['ACP_ADMIN_EMAIL', 'ACP_CONFIG_BUCKET', 'ACP_INSTALLATION_NAME', 'ACP_TABLE_PREFIX', 'ACP_VERSION', 'NODE_OPTIONS'];
    // The ops function makes an administrator's account, so it knows the pool, and where the console is for the
    // invitation's button; it verifies no tokens.
    expect(env['acp-acp-ops']).toEqual([...state, 'ACP_CONSOLE_ADDRESS', 'ACP_USER_POOL_ID'].sort());
    expect(env['acp-acp-housekeeping']).toEqual(state);
    // The functions that use the connection to AWS agents are told its settings and the one function to ask.
    const connection = ['ACP_AGENT_CONTROL', 'ACP_AGENT_REGIONS'];
    expect(env['acp-acp-api']).toEqual([...state, ...connection, 'ACP_AGENTS_FUNCTION', 'ACP_CONSOLE_ADDRESS', 'ACP_JWT_ISSUER', 'ACP_USER_POOL_CLIENT_ID', 'ACP_USER_POOL_ID'].sort());
    expect(env['acp-acp-agent-sync']).toEqual([...state, ...connection, 'ACP_AGENTS_FUNCTION'].sort());
    // The agents function is told what it may look at, and nothing about the installation's data or people.
    expect(env['acp-acp-agents']).toEqual([...connection, 'NODE_OPTIONS']);
    for (const f of Object.values(application.findResources('AWS::Lambda::Function')).filter((x) => typeof x.Properties.FunctionName === 'string' && x.Properties.FunctionName !== 'acp-acp-agents')) {
      expect((f.Properties.Environment.Variables as Record<string, unknown>).ACP_ADMIN_EMAIL).toBe('admin@example.org');
    }
  });
  it('runs housekeeping and the look at AWS agents once a day, and nothing else on a schedule', () => {
    const rules = Object.values(application.findResources('AWS::Events::Rule'));
    expect(rules.map((r) => r.Properties.Name).sort()).toEqual(['acp-acp-agent-sync', 'acp-acp-housekeeping']);
    for (const r of rules) {
      const rule = r.Properties;
      expect(rule.ScheduleExpression).toBe('rate(1 day)');
      expect(rule.State).toBe('ENABLED');
      expect(rule.Targets).toHaveLength(1);
      expect(JSON.stringify(rule.Targets[0].Arn)).toContain(rule.Name === 'acp-acp-housekeeping' ? 'Fnhousekeeping' : 'Fnagentsync');
      expect(rule.Targets[0].Input).toBeUndefined();
    }
  });
  it('alarms on errors from the API and from the jobs nobody watches', () => {
    const alarms = Object.values(application.findResources('AWS::CloudWatch::Alarm')).map((a) => a.Properties.AlarmName as string);
    expect(alarms.sort()).toEqual(['acp-acp-agent-sync-errors', 'acp-acp-api-errors', 'acp-acp-housekeeping-errors']);
  });
});

describe('application stack: least privilege', () => {
  let byFn: Record<FunctionKey, Statement[]>;
  beforeAll(() => {
    byFn = statementsByFunction(application);
  });
  it('no function that holds the installation’s data can reach a model or an agent, send email, read secrets, write IAM or change code', () => {
    const forbidden = /^(bedrock|bedrock-[a-z-]+|cloudwatch|ses|sesv2|secretsmanager|ssm|kms|sqs|sns|states|ecs|sts):|^iam:|^lambda:|^\*$|:\*$/;
    for (const key of DATA_KEYS) {
      // The one exception, tested on its own below: asking the agents function.
      const actions = allowed(byFn[key].filter((s) => s.Sid !== 'AgentsAsk'));
      expect(actions.length, key).toBeGreaterThan(0);
      expect(actions.filter((a) => forbidden.test(a)), key).toEqual([]);
      // Everything a function may do is state access, looking a person up, or tracing.
      expect(actions.filter((a) => !/^(dynamodb|s3|cognito-idp|xray):/.test(a)), key).toEqual([]);
      expect(byFn[key].filter((s) => s.Effect !== 'Allow'), key).toEqual([]);
      // Nobody updates items in place or scans a table.
      expect(actions.filter((a) => /^dynamodb:(UpdateItem|Scan|PartiQL|BatchGetItem|DescribeTable|CreateTable|DeleteTable|UpdateTable)/.test(a)), key).toEqual([]);
    }
  });
  it('every table grant matches the declared access, and names that table and its indexes only', () => {
    for (const key of KEYS) {
      for (const t of TABLE_NAMES) {
        expect(tableActions(byFn[key], t), `${key}/${t}`).toEqual([...new Set(TABLE_ACCESS[key][t])].sort());
        for (const s of onTable(byFn[key], t)) expect(JSON.stringify(s.Resource), `${key}/${t}`).not.toMatch(/"\*"/);
      }
      const dynamo = byFn[key].filter((s) => actionsOf(s).some((a) => a.startsWith('dynamodb:')));
      expect(dynamo, key).toHaveLength(TABLE_NAMES.filter((t) => TABLE_ACCESS[key][t].length > 0).length);
      for (const s of dynamo) expect(TABLE_NAMES.filter((t) => JSON.stringify(s.Resource).includes(`Table${t}`)), key).toHaveLength(1);
    }
  });
  it('the API function reads and writes the four tables but deletes only registry items', () => {
    expect(tableActions(byFn.api, 'registry')).toEqual(['dynamodb:BatchWriteItem', 'dynamodb:ConditionCheckItem', 'dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query']);
    for (const t of ['config', 'ledger']) expect(tableActions(byFn.api, t), t).toEqual(['dynamodb:ConditionCheckItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query']);
  });
  it('the audit table is append-only for the API function: it can add and read entries, never change or delete one', () => {
    expect(tableActions(byFn.api, 'audit')).toEqual(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query']);
    expect(allowed(onTable(byFn.api, 'audit')).filter((a) => /Delete|Update|Batch|\*/.test(a))).toEqual([]);
    // Deleting audit entries is reserved for the functions that erase a deleted workspace.
    const deleters = KEYS.filter((k) => tableActions(byFn[k], 'audit').some((a) => DELETES.test(a)));
    expect(deleters.sort()).toEqual(['housekeeping', 'ops']);
  });
  it('the API and ops functions can look a person up and make an invited person\'s account, and do nothing else in the user pool', () => {
    for (const key of ['api', 'ops'] as const) {
      const cognito = byFn[key].filter((s) => actionsOf(s).some((a) => a.startsWith('cognito-idp:')));
      expect(cognito, key).toHaveLength(1);
      expect(actionsOf(cognito[0]!).sort(), key).toEqual(['cognito-idp:AdminCreateUser', 'cognito-idp:AdminGetUser']);
      expect(JSON.stringify(cognito[0]!.Resource), key).toContain('UserPool');
      expect(JSON.stringify(cognito[0]!.Resource), key).not.toMatch(/"\*"/);
      // Nothing that sets or reads a password, changes, disables, deletes or lists people, or signs in as one.
      expect(allowed(byFn[key]).filter((a) => /^cognito-idp:(Admin(?!GetUser$|CreateUser$)|Create|Delete|Update|Set|List|Initiate|\*)/.test(a)), key).toEqual([]);
    }
    expect(allowed(byFn.housekeeping).filter((a) => a.startsWith('cognito-idp:'))).toEqual([]);
  });
  it('the API function reads and creates objects under workspaces/ and can never delete or list them', () => {
    const s3 = byFn.api.filter((s) => actionsOf(s).some((a) => a.startsWith('s3:')));
    expect(s3.flatMap(actionsOf).sort()).toEqual(['s3:GetObject', 's3:PutObject']);
    for (const s of s3) expect(JSON.stringify(s.Resource)).toContain('/workspaces/*');
  });
  it('housekeeping and the AWS administrator’s function erase deleted workspaces: every table, every object version, nothing read', () => {
    for (const key of ['housekeeping', 'ops'] as const) {
      for (const t of TABLE_NAMES) expect(tableActions(byFn[key], t), `${key}/${t}`).toEqual(expect.arrayContaining(['dynamodb:BatchWriteItem', 'dynamodb:DeleteItem', 'dynamodb:Query']));
      for (const t of ['config', 'ledger']) expect(tableActions(byFn[key], t), `${key}/${t}`).toEqual(['dynamodb:BatchWriteItem', 'dynamodb:DeleteItem', 'dynamodb:Query']);
      const s3 = byFn[key].filter((s) => actionsOf(s).some((a) => a.startsWith('s3:')));
      expect(s3.flatMap(actionsOf).sort(), key).toEqual(['s3:DeleteObject', 's3:DeleteObjectVersion', 's3:ListBucketVersions']);
      const list = s3.find((s) => actionsOf(s).includes('s3:ListBucketVersions'))!;
      expect(list.Condition, key).toEqual({ StringLike: { 's3:prefix': 'workspaces/*' } });
      const erase = s3.find((s) => actionsOf(s).includes('s3:DeleteObjectVersion'))!;
      expect(JSON.stringify(erase.Resource), key).toContain('/workspaces/*');
    }
    // Housekeeping adds nothing to the audit table; the AWS administrator's function records what was done from the AWS account.
    expect(tableActions(byFn.housekeeping, 'audit')).toEqual(['dynamodb:BatchWriteItem', 'dynamodb:DeleteItem', 'dynamodb:Query']);
    expect(tableActions(byFn.ops, 'audit')).toEqual(['dynamodb:BatchWriteItem', 'dynamodb:DeleteItem', 'dynamodb:PutItem', 'dynamodb:Query']);
  });
});

describe('application stack: AI agents in this AWS account', () => {
  const INVOKES = /Invoke|Converse|Retrieve|StartSession|RunTask|^bedrock:(Create|Delete|Prepare|Associate|Disassociate|Put|Tag|Untag)|^bedrock-agentcore:(Create|Delete(?!ResourcePolicy$)|Update|Put(?!ResourcePolicy$)|Tag|Untag|Stop|Start)|^iam:|^sts:|^\*$|:\*$/;
  // Every function may send traces (X-Ray); that statement is set aside here and checked once below.
  const isTracing = (x: Statement) => actionsOf(x).every((a) => a.startsWith('xray:'));
  const agentsOf = (t: Template) => statementsByFunction(t).agents.filter((x) => !isTracing(x));
  const bySid = (stmts: Statement[]) => Object.fromEntries(stmts.map((s) => [s.Sid ?? '?', s]));
  const text = (v: unknown) => JSON.stringify(v);
  let full: Statement[];
  beforeAll(() => {
    full = agentsOf(application);
  });

  it('the agents function may find agents, read their state and usage, and switch them: exactly these actions and no other', () => {
    expect(allowed(full).sort()).toEqual(
      [
        'bedrock-agentcore:DeleteResourcePolicy',
        'bedrock-agentcore:GetAgentRuntime',
        'bedrock-agentcore:GetResourcePolicy',
        'bedrock-agentcore:ListAgentRuntimes',
        'bedrock-agentcore:PutResourcePolicy',
        'bedrock:GetAgentAlias',
        'bedrock:ListAgentAliases',
        'bedrock:ListAgents',
        'bedrock:UpdateAgentAlias',
        'cloudwatch:GetMetricData',
        'cloudwatch:ListMetrics',
        'pricing:GetProducts',
      ].sort(),
    );
    // What the code lists as its actions is what the role is given.
    const declared = [AGENT_ACTIONS.list, AGENT_ACTIONS.aliasesRead, AGENT_ACTIONS.runtimeRead, AGENT_ACTIONS.metrics, AGENT_ACTIONS.prices, AGENT_ACTIONS.aliasRead, AGENT_ACTIONS.aliasSwitch, AGENT_ACTIONS.runtimeSwitch].flat();
    expect(allowed(full).sort()).toEqual([...declared].sort());
  });
  it('it cannot invoke an agent, a runtime or a model, create or delete one, touch IAM, or reach the installation’s data', () => {
    expect(allowed(full).filter((a) => INVOKES.test(a))).toEqual([]);
    // The one action outside the agent services and CloudWatch reads AWS's public price list, and nothing of the account's.
    expect(allowed(full).filter((a) => !/^(bedrock|bedrock-agentcore|cloudwatch):/.test(a))).toEqual(['pricing:GetProducts']);
    expect(allowed(full).filter((a) => /^(dynamodb|s3|cognito-idp|lambda|logs|secretsmanager|ssm|kms|ce|cur|billing|budgets|account|organizations):/.test(a))).toEqual([]);
    // Every action of the two agent services, by name: nothing arrives by wildcard.
    for (const a of allowed(full)) expect(a).toMatch(/^[a-z-]+:[A-Za-z]+$/);
    // The same holds for every other function: none holds a permission over agents or metrics at all.
    for (const key of DATA_KEYS) expect(allowed(statementsByFunction(application)[key]).filter((a) => /^(bedrock|bedrock-agentcore|cloudwatch|pricing):/.test(a)), key).toEqual([]);
  });
  it('everything it may change is in this account and the region it is installed in; only listing, metrics and list prices have no narrower resource', () => {
    const s = bySid(full);
    expect(Object.keys(s).sort()).toEqual(['AgentAliasRead', 'AgentAliasSwitch', 'AgentAliasesRead', 'AgentUsageRead', 'AgentsFind', 'EndpointPoliciesNever', 'ListPricesRead', 'RuntimePolicySwitch', 'RuntimesRead']);
    expect(s.AgentsFind!.Resource).toBe('*');
    expect(s.AgentUsageRead!.Resource).toBe('*');
    expect(s.ListPricesRead!.Resource).toBe('*');
    expect(actionsOf(s.ListPricesRead!)).toEqual(['pricing:GetProducts']);
    const scoped: Array<[string, string, string]> = [
      ['AgentAliasesRead', 'bedrock', 'agent/*'],
      ['AgentAliasRead', 'bedrock', 'agent-alias/*'],
      ['AgentAliasSwitch', 'bedrock', 'agent-alias/*'],
      ['RuntimesRead', 'bedrock-agentcore', 'runtime/*'],
      ['RuntimePolicySwitch', 'bedrock-agentcore', 'runtime/*'],
      ['EndpointPoliciesNever', 'bedrock-agentcore', 'runtime/*/runtime-endpoint/*'],
    ];
    for (const [sid, service, resource] of scoped) {
      expect(s[sid]!.Resource, sid).toEqual({ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:${service}:`, { Ref: 'AWS::Region' }, ':', { Ref: 'AWS::AccountId' }, `:${resource}`]] });
      expect(s[sid]!.Condition, sid).toBeUndefined();
    }
    expect(actionsOf(s.AgentAliasSwitch!)).toEqual(['bedrock:UpdateAgentAlias']);
    expect(actionsOf(s.RuntimePolicySwitch!).sort()).toEqual(['bedrock-agentcore:DeleteResourcePolicy', 'bedrock-agentcore:PutResourcePolicy']);
  });
  it('it never writes the policy of a runtime endpoint: the one explicit Deny in the stack', () => {
    const denies = full.filter((x) => x.Effect !== 'Allow');
    expect(denies).toHaveLength(1);
    expect(denies[0]!.Sid).toBe('EndpointPoliciesNever');
    expect(actionsOf(denies[0]!).sort()).toEqual(['bedrock-agentcore:DeleteResourcePolicy', 'bedrock-agentcore:PutResourcePolicy']);
    expect(text(denies[0]!.Resource)).toContain(':runtime/*/runtime-endpoint/*');
    // The statement the function writes is named in the contracts, so that it can be found and removed by hand.
    expect(AGENT_SWITCH_OFF_SID).toBe('AgentControlPlaneSwitchedOff');
  });
  it('only the API and the daily check may ask it, and that is the only function either may invoke', () => {
    const byFn = statementsByFunction(application);
    for (const key of ['api', 'agent-sync'] as const) {
      const lambdas = byFn[key].filter((x) => actionsOf(x).some((a) => a.startsWith('lambda:')));
      expect(lambdas, key).toHaveLength(1);
      expect(lambdas[0]!.Sid, key).toBe('AgentsAsk');
      expect(actionsOf(lambdas[0]!), key).toEqual(['lambda:InvokeFunction']);
      expect(text(lambdas[0]!.Resource), key).toMatch(/^\{"Fn::GetAtt":\["Fnagents[A-F0-9]+","Arn"\]\}$/);
    }
    for (const key of ['ops', 'housekeeping', 'agents'] as const) expect(allowed(byFn[key]).filter((a) => a.startsWith('lambda:')), key).toEqual([]);
  });
  it('the daily check writes what it found and nothing else: no card, no setting, no object, no deletion, no person', () => {
    const sync = statementsByFunction(application)['agent-sync'];
    expect(tableActions(sync, 'registry')).toEqual(['dynamodb:ConditionCheckItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query']);
    expect(tableActions(sync, 'ledger')).toEqual(['dynamodb:ConditionCheckItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query']);
    expect(tableActions(sync, 'audit')).toEqual(['dynamodb:PutItem']);
    expect(tableActions(sync, 'config')).toEqual([]);
    expect(allowed(sync).filter((a) => /^(s3|cognito-idp):/.test(a) || DELETES.test(a))).toEqual([]);
  });
  it('the agents function has no table, no bucket and no user pool; besides agents and metrics it may only send traces', () => {
    const tracing = statementsByFunction(application).agents.filter(isTracing);
    expect(tracing.flatMap(actionsOf).sort()).toEqual(['xray:PutTelemetryRecords', 'xray:PutTraceSegments']);
    expect(full.filter((x) => actionsOf(x).some((a) => /^(dynamodb|s3|cognito-idp):/.test(a)))).toEqual([]);
    expect(text(full)).not.toMatch(/Table|Bucket|UserPool/);
  });

  describe('agentControl=read-only', () => {
    let readOnly: Template;
    beforeAll(() => {
      readOnly = synth({ agentControl: 'read-only' }).application;
    });
    it('grants nothing that changes anything at AWS', () => {
      const stmts = agentsOf(readOnly);
      expect(allowed(stmts).sort()).toEqual(['bedrock-agentcore:GetAgentRuntime', 'bedrock-agentcore:GetResourcePolicy', 'bedrock-agentcore:ListAgentRuntimes', 'bedrock:ListAgentAliases', 'bedrock:ListAgents', 'cloudwatch:GetMetricData', 'cloudwatch:ListMetrics', 'pricing:GetProducts']);
      expect(allowed(stmts).filter((a) => /:(Update|Put|Delete|Create|Tag|Untag)/.test(a))).toEqual([]);
      expect(stmts.filter((x) => x.Effect !== 'Allow')).toEqual([]);
    });
    it('tells the functions so', () => {
      for (const f of Object.values(readOnly.findResources('AWS::Lambda::Function')).filter((x) => /agent|api/.test(String(x.Properties.FunctionName)))) {
        expect((f.Properties.Environment.Variables as Record<string, unknown>).ACP_AGENT_CONTROL, f.Properties.FunctionName as string).toBe('read-only');
      }
    });
  });

  describe('agentControl=off', () => {
    let off: Template;
    beforeAll(() => {
      off = synth({ agentControl: 'off' }).application;
    });
    it('deploys neither function, no schedule for them, and no permission over agents anywhere', () => {
      const fns = Object.values(off.findResources('AWS::Lambda::Function')).map((f) => f.Properties.FunctionName).filter(Boolean);
      expect(fns.sort()).toEqual(['acp-acp-api', 'acp-acp-housekeeping', 'acp-acp-ops']);
      expect(Object.values(off.findResources('AWS::Events::Rule')).map((r) => r.Properties.Name)).toEqual(['acp-acp-housekeeping']);
      expect(Object.values(off.findResources('AWS::CloudWatch::Alarm')).map((a) => a.Properties.AlarmName as string).sort()).toEqual(['acp-acp-api-errors', 'acp-acp-housekeeping-errors']);
      const everything = Object.values(off.findResources('AWS::IAM::Policy')).flatMap((p) => p.Properties.PolicyDocument.Statement as Statement[]);
      expect(allowed(everything).filter((a) => /^(bedrock|bedrock-agentcore|cloudwatch|lambda):/.test(a))).toEqual([]);
      expect(everything.filter((x) => x.Effect !== 'Allow')).toEqual([]);
    });
    it('tells no function about a connection', () => {
      for (const f of Object.values(off.findResources('AWS::Lambda::Function')).filter((x) => typeof x.Properties.FunctionName === 'string')) {
        expect(Object.keys(f.Properties.Environment.Variables as Record<string, unknown>).filter((n) => n.startsWith('ACP_AGENT')), f.Properties.FunctionName as string).toEqual([]);
      }
      expect(text(off.findOutputs('InstallOptions'))).toContain('agentControl');
    });
  });

  describe('agentRegions and agentTag', () => {
    let t: Template;
    beforeAll(() => {
      t = synth({ agentRegions: ['eu-west-1', 'us-east-1'], agentTag: { key: 'acp-switch', value: 'allowed' } }).application;
    });
    it('names each region’s resources and no other region’s', () => {
      const s = bySid(agentsOf(t));
      const expected = (service: string, resource: string) => ['eu-west-1', 'us-east-1'].map((region) => ({ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:${service}:${region}:`, { Ref: 'AWS::AccountId' }, `:${resource}`]] }));
      expect(s.AgentAliasSwitch!.Resource).toEqual(expected('bedrock', 'agent-alias/*'));
      expect(s.RuntimePolicySwitch!.Resource).toEqual(expected('bedrock-agentcore', 'runtime/*'));
      expect(s.AgentAliasesRead!.Resource).toEqual(expected('bedrock', 'agent/*'));
      expect(text(agentsOf(t))).not.toContain('AWS::Region');
    });
    it('with a tag, AWS refuses a switch of anything that does not carry it; reading stays unconditional', () => {
      const s = bySid(agentsOf(t));
      const tagged = { StringEquals: { 'aws:ResourceTag/acp-switch': 'allowed' } };
      expect(s.AgentAliasSwitch!.Condition).toEqual(tagged);
      expect(s.RuntimePolicySwitch!.Condition).toEqual(tagged);
      for (const sid of ['AgentsFind', 'AgentAliasesRead', 'RuntimesRead', 'AgentUsageRead', 'AgentAliasRead']) expect(s[sid]!.Condition, sid).toBeUndefined();
      // Reading tags is granted only here, so that the page can say which agents may be switched.
      expect(actionsOf(s.AgentAliasTagsRead!)).toEqual(['bedrock:ListTagsForResource']);
      expect(text(s.AgentAliasTagsRead!.Resource)).toContain(':agent-alias/*');
      expect(actionsOf(s.RuntimeTagsRead!)).toEqual(['bedrock-agentcore:ListTagsForResource']);
      expect(allowed(agentsOf(t)).filter((a) => INVOKES.test(a))).toEqual([]);
      expect(allowed(full).filter((a) => a.endsWith(':ListTagsForResource'))).toEqual([]);
    });
    it('tells the functions the regions and the tag, and records the choices for the next upgrade', () => {
      const api = Object.values(t.findResources('AWS::Lambda::Function')).find((f) => f.Properties.FunctionName === 'acp-acp-api')!.Properties.Environment.Variables as Record<string, unknown>;
      expect(api).toMatchObject({ ACP_AGENT_CONTROL: 'full', ACP_AGENT_REGIONS: 'eu-west-1,us-east-1', ACP_AGENT_TAG: 'acp-switch=allowed' });
      const options = text(t.findOutputs('InstallOptions'));
      expect(options).toContain('eu-west-1,us-east-1');
      expect(options).toContain('acp-switch=allowed');
    });
  });
});

describe('what is no longer deployed', () => {
  it('no seeding, aggregation, run or rollup tables, defaults bundle or split services', () => {
    const all = [foundation, consoleT, application].map((t) => JSON.stringify(t.toJSON())).join('\n');
    expect(all).not.toMatch(/aggregat|SeedDefaults|SeedProvider|DefaultsSha256|control-api|reporting-api|acp-acp-runs|Table-?runs|gsi2/i);
    for (const t of [foundation, consoleT, application]) {
      t.resourceCountIs('AWS::CloudFormation::CustomResource', 0);
      // The only custom resources are the CDK's own: console asset deployment and emptying the console bucket on uninstall.
      const custom = Object.values(t.toJSON().Resources as Record<string, { Type: string }>).map((r) => r.Type).filter((type) => type.startsWith('Custom::'));
      expect(custom.filter((type) => !['Custom::CDKBucketDeployment', 'Custom::S3AutoDeleteObjects'].includes(type))).toEqual([]);
    }
    expect(LAMBDA_ENTRIES.some((e) => 'embedDefaults' in e)).toBe(false);
  });
  it('contains no use case runtime, workflow engine, queue, firewall or code deployment capability (A31)', () => {
    const forbidden = [
      'AWS::ECS::Cluster', 'AWS::ECS::Service', 'AWS::ECS::TaskDefinition', 'AWS::Batch::JobQueue', 'AWS::Batch::ComputeEnvironment', 'AWS::StepFunctions::StateMachine',
      'AWS::CodeBuild::Project', 'AWS::EC2::Instance', 'AWS::BedrockAgentCore::Runtime', 'AWS::SQS::Queue', 'AWS::SNS::Topic', 'AWS::Lambda::EventSourceMapping',
      'AWS::Lambda::Url', 'AWS::IAM::ManagedPolicy', 'AWS::IAM::User', 'AWS::IAM::AccessKey', 'AWS::SecretsManager::Secret', 'AWS::SES::EmailIdentity', 'Custom::S3BucketNotifications',
      // Nothing that is billed just for existing.
      'AWS::WAFv2::WebACL', 'AWS::WAFv2::WebACLAssociation', 'AWS::KMS::Key', 'AWS::EC2::VPC', 'AWS::EC2::NatGateway',
    ];
    for (const t of [foundation, consoleT, application]) for (const type of forbidden) expect(Object.keys(t.findResources(type)), type).toEqual([]);
    // The application stack owns no bucket of its own: the documents and console buckets live in the other stacks.
    application.resourceCountIs('AWS::S3::Bucket', 0);
  });
});

describe('an installation has no demo in it', () => {
  it('no demo function, routes or anonymous endpoints', () => {
    const lambdaDir = mkdtempSync(join(tmpdir(), 'acp-prod-lambdas-'));
    for (const e of [...LAMBDA_ENTRIES, MESSAGES_ENTRY]) {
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
