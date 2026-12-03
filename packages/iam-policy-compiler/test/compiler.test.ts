import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { loadConfigDirectory } from '@acp/config';
import type { AgentPermissionsDocument, PermissionsBoundaryDocument } from '@acp/contracts';
import { compileWorkloadRole, compileBoundary, computeDrift, workloadRoleName, IamCompileError, normalisePolicy, scopedPassRoleStatement, type ObservedRole } from '../src/index';

const loaded = loadConfigDirectory(join(__dirname, '../../../config/defaults'));
const boundary = loaded.documents.get('permissions-boundary')!.data as unknown as PermissionsBoundaryDocument;
const perms = loaded.documents.get('permissions.invoice-review-permissions')!.data as unknown as AgentPermissionsDocument;
const ctx = { partition: 'aws', accountId: '123456789012', region: 'us-east-1', installationName: 'acp', agentApiId: 'abc123defg', tablePrefix: 'acp-acp-', secretPrefix: 'acp/acp/' };

describe('compileWorkloadRole', () => {
  const role = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'sandbox', boundary, permissions: perms });
  it('uses deterministic names, path and tags', () => {
    expect(role.roleName).toBe('acp-acp-invoice-review-sbx');
    expect(role.path).toBe('/acp/acp/workloads/');
    expect(role.roleArn).toBe('arn:aws:iam::123456789012:role/acp/acp/workloads/acp-acp-invoice-review-sbx');
    expect(role.tags).toMatchObject({ 'acp:agent-id': 'invoice-review', 'acp:stage': 'sandbox', 'acp:managed': 'true' });
  });
  it('trusts only the Lambda service principal in this account', () => {
    const st = role.trustPolicy.Statement[0] as unknown as Record<string, unknown>;
    expect(st.Principal).toEqual({ Service: 'lambda.amazonaws.com' });
    expect(st.Condition).toEqual({ StringEquals: { 'aws:SourceAccount': '123456789012' } });
  });
  it('denies asynchronous, batch, agent and flow inference paths; synchronous invocation is not blanket-denied', () => {
    const deny = role.inlinePolicy.Statement.find((s) => s.Sid === 'DenyDirectInference')!;
    expect(deny.Effect).toBe('Deny');
    for (const a of ['bedrock:CreateModelInvocationJob', 'bedrock:InvokeAgent', 'bedrock:InvokeFlow', 'bedrock:RetrieveAndGenerate', 'bedrock:PutModelInvocationLoggingConfiguration', 'bedrock-agentcore:*']) expect(deny.Action).toContain(a);
    for (const a of ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream', 'bedrock:*']) expect(deny.Action).not.toContain(a);
  });
  it('denies asynchronous invocation by resource, because it has no IAM action of its own', () => {
    // StartAsyncInvoke is authorised as bedrock:InvokeModel on an async-invoke resource.
    for (const doc of [role.inlinePolicy, compileBoundary(ctx, boundary)]) {
      expect(doc.Statement.find((s) => s.Sid === 'DenyAsyncInference')).toEqual({ Sid: 'DenyAsyncInference', Effect: 'Deny', Action: ['bedrock:InvokeModel'], Resource: ['arn:aws:bedrock:*:*:async-invoke/*'] });
      expect(JSON.stringify(doc)).not.toContain('StartAsyncInvoke');
    }
  });
  it('denies Bedrock API keys and the OpenAI-compatible endpoint, in the role and in the boundary', () => {
    for (const doc of [role.inlinePolicy, compileBoundary(ctx, boundary)]) {
      const deny = doc.Statement.find((s) => s.Sid === 'DenyDirectInference')!;
      expect(deny.Action).toEqual(expect.arrayContaining(['bedrock:CallWithBearerToken', 'bedrock-mantle:*']));
    }
  });
  it('adds the default Bedrock project only when the boundary opts in, and only for the approved models', () => {
    const models = [
      { ref: 'direct', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/vendor.model-a-v1:0'] },
      { ref: 'profiled', foundationModelArns: ['arn:aws:bedrock:us-west-2::foundation-model/vendor.model-b-v1:0'], inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.vendor.model-b-v1:0' },
    ];
    const project = 'arn:aws:bedrock:*:123456789012:project/default';
    const off = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms, models });
    expect(JSON.stringify(off.inlinePolicy)).not.toContain(':project/');
    expect(JSON.stringify(compileBoundary(ctx, boundary))).not.toContain(':project/');

    const optedIn = { ...boundary, allowedCapabilities: [...boundary.allowedCapabilities, 'bedrock-default-project' as const] };
    const on = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary: optedIn, permissions: perms, models });
    expect(on.inlinePolicy.Statement.find((s) => s.Sid === 'ApprovedModelsDefaultProject')).toEqual({
      Sid: 'ApprovedModelsDefaultProject',
      Effect: 'Allow',
      Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      Resource: [project],
      Condition: { StringEquals: { 'bedrock:ModelArn': ['arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.vendor.model-b-v1:0', 'arn:aws:bedrock:us-east-1::foundation-model/vendor.model-a-v1:0', 'arn:aws:bedrock:us-west-2::foundation-model/vendor.model-b-v1:0'] } },
    });
    expect(compileBoundary(ctx, optedIn).Statement.find((s) => s.Sid === 'CeilingBedrockDefaultProject')).toMatchObject({ Effect: 'Allow', Resource: [project] });
    // No approved models, or a tripped circuit breaker: no project permission either.
    expect(JSON.stringify(compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary: optedIn, permissions: perms }).inlinePolicy)).not.toContain(':project/');
    expect(JSON.stringify(compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary: optedIn, permissions: perms, models, modelAccessSuspended: true }).inlinePolicy)).not.toContain(':project/');
    // The project capability is meaningless without model invocation.
    expect(() => compileBoundary(ctx, { ...optedIn, allowedCapabilities: optedIn.allowedCapabilities.filter((c) => c !== 'bedrock-invoke') })).toThrow(/requires the bedrock-invoke capability/);
  });
  it('with no approved models, the role cannot invoke any model (no allow exists)', () => {
    expect(role.inlinePolicy.Statement.some((s) => s.Effect === 'Allow' && s.Action.some((a) => a.startsWith('bedrock:')))).toBe(false);
  });
  it('allows model invocation only on the exact approved model and inference-profile ARNs', () => {
    const models = [
      { ref: 'direct', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/vendor.model-a-v1:0'] },
      { ref: 'profiled', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/vendor.model-b-v1:0', 'arn:aws:bedrock:us-west-2::foundation-model/vendor.model-b-v1:0'], inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.vendor.model-b-v1:0' },
    ];
    const r = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms, models });
    const direct = r.inlinePolicy.Statement.find((s) => s.Sid === 'ApprovedModels')!;
    expect(direct).toMatchObject({ Effect: 'Allow', Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'], Resource: ['arn:aws:bedrock:us-east-1::foundation-model/vendor.model-a-v1:0'] });
    expect(r.inlinePolicy.Statement.find((s) => s.Sid === 'ApprovedModelProfile1')!.Resource).toEqual(['arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.vendor.model-b-v1:0']);
    const via = r.inlinePolicy.Statement.find((s) => s.Sid === 'ApprovedModelViaProfile1')!;
    expect(via.Condition).toEqual({ StringEquals: { 'bedrock:InferenceProfileArn': 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.vendor.model-b-v1:0' } });
    expect(JSON.stringify(r.inlinePolicy)).not.toMatch(/foundation-model\/\*/);
    expect(r.desiredHash).not.toBe(compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms }).desiredHash);
  });
  it('a global inference profile also grants the Region-less foundation-model ARN, only through the profile', () => {
    const profile = 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/global.vendor.model-c-v1:0';
    const fms = ['arn:aws:bedrock:us-east-1::foundation-model/vendor.model-c-v1:0', 'arn:aws:bedrock:::foundation-model/vendor.model-c-v1:0'];
    const r = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms, models: [{ ref: 'global', foundationModelArns: fms, inferenceProfileArn: profile }] });
    const via = r.inlinePolicy.Statement.find((s) => s.Sid === 'ApprovedModelViaProfile0')!;
    expect(via.Resource).toEqual([...fms].sort());
    expect(via.Condition).toEqual({ StringEquals: { 'bedrock:InferenceProfileArn': profile } });
    expect(r.inlinePolicy.Statement.some((s) => s.Sid === 'ApprovedModels')).toBe(false);
    expect(() => compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms, models: [{ ref: 'x', foundationModelArns: ['arn:aws:bedrock:::foundation-model/m'] }] })).toThrow(/global inference profile/);
  });
  it('the circuit breaker replaces model allows with an explicit deny', () => {
    const r = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms, models: [{ ref: 'direct', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/vendor.model-a-v1:0'] }], modelAccessSuspended: true });
    expect(r.inlinePolicy.Statement.find((s) => s.Sid === 'ModelCircuitBreaker')).toMatchObject({ Effect: 'Deny', Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'], Resource: '*' });
    expect(r.inlinePolicy.Statement.some((s) => s.Sid.startsWith('ApprovedModel'))).toBe(false);
  });
  it('rejects malformed model ARNs, other accounts\' profiles and a boundary that cannot carry model grants', () => {
    const compile = (models: Parameters<typeof compileWorkloadRole>[0]['models'], b = boundary) => () => compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary: b, permissions: perms, models });
    expect(compile([{ ref: 'x', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/*'] }])).toThrow(/malformed foundation-model ARN/);
    expect(compile([{ ref: 'x', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/m'], inferenceProfileArn: 'arn:aws:bedrock:us-east-1:999999999999:inference-profile/us.m' }])).toThrow(/inference profile/);
    const ok = [{ ref: 'x', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/m'] }];
    expect(compile(ok, { ...boundary, allowedCapabilities: boundary.allowedCapabilities.filter((c) => c !== 'bedrock-invoke') })).toThrow(/bedrock-invoke/);
    expect(compile(ok, { ...boundary, deniedServicePrefixes: [...(boundary.deniedServicePrefixes ?? []), 'bedrock'] })).toThrow(/bedrock service prefix/);
  });
  it('the boundary caps model invocation to model resources in this account', () => {
    const b = compileBoundary(ctx, boundary);
    expect(b.Statement.find((s) => s.Sid === 'CeilingBedrockInvoke')).toMatchObject({ Effect: 'Allow', Resource: ['arn:aws:bedrock:*::foundation-model/*', 'arn:aws:bedrock:*:123456789012:inference-profile/*', 'arn:aws:bedrock:*:123456789012:application-inference-profile/*'] });
  });
  it('denies escalation, SES and ACP internal state', () => {
    const esc = role.inlinePolicy.Statement.find((s) => s.Sid === 'DenyEscalationAndMediatedServices')!;
    expect(esc.Action).toEqual(expect.arrayContaining(['iam:*', 'sts:AssumeRole', 'ses:*', 'sesv2:*', 'lambda:UpdateFunctionCode']));
    const internal = role.inlinePolicy.Statement.find((s) => s.Sid === 'DenyAcpInternalState')!;
    expect(internal.Resource).toContain('arn:aws:dynamodb:us-east-1:123456789012:table/acp-acp-*');
  });
  it('only allows the agent API and its own logs when no grants are present', () => {
    const allows = role.inlinePolicy.Statement.filter((s) => s.Effect === 'Allow').flatMap((s) => s.Action);
    expect(allows.sort()).toEqual(['execute-api:Invoke', 'logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents']);
  });
  it('hashes are stable', () => {
    const again = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'sandbox', boundary, permissions: perms });
    expect(again.desiredHash).toBe(role.desiredHash);
    const prod = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms });
    expect(prod.desiredHash).not.toBe(role.desiredHash);
  });
  it('compiles scoped read grants per stage', () => {
    const p: AgentPermissionsDocument = { ...perms, grants: [{ capability: 's3-read', mode: 'direct', resources: ['arn:aws:s3:::customer-invoices'], stages: ['production'] }] };
    const prod = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: p });
    const grant = prod.inlinePolicy.Statement.find((s) => s.Sid.startsWith('Grant0'))!;
    expect(grant.Resource).toEqual(['arn:aws:s3:::customer-invoices', 'arn:aws:s3:::customer-invoices/*']);
    const sbx = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'sandbox', boundary, permissions: p });
    expect(sbx.inlinePolicy.Statement.some((s) => s.Sid.startsWith('Grant'))).toBe(false);
  });
  it('rejects wildcards, wrong services, ACP internals, other partitions and boundary overreach', () => {
    const bad = (resources: string[], capability: 's3-read' | 'dynamodb-read' = 's3-read', b = boundary) => () =>
      compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary: b, permissions: { ...perms, grants: [{ capability, mode: 'direct', resources, stages: ['production'] }] } });
    expect(bad(['arn:aws:s3:::*'])).toThrow(IamCompileError);
    expect(bad(['arn:aws:dynamodb:us-east-1:123456789012:table/t'], 's3-read')).toThrow(/expected s3/);
    expect(bad(['arn:aws:dynamodb:us-east-1:123456789012:table/acp-acp-runs'], 'dynamodb-read')).toThrow(/internal/);
    expect(bad(['arn:aws-cn:s3:::bucket'])).toThrow(/partition/);
    expect(bad(['arn:aws:s3:::bucket'], 's3-read', { ...boundary, allowedCapabilities: ['acp-agent-api'] })).toThrow(/exceeds permissions boundary/);
  });
  it('rejects permissions documents for a different agent', () => {
    expect(() => compileWorkloadRole({ ctx, agentId: 'other', stage: 'sandbox', boundary, permissions: perms })).toThrow(/not other/);
  });
  it('truncates long role names deterministically within 64 chars', () => {
    const n = workloadRoleName('installation-name-long', 'a'.repeat(50), 'production');
    expect(n.length).toBeLessThanOrEqual(64);
    expect(workloadRoleName('installation-name-long', 'a'.repeat(50), 'production')).toBe(n);
  });
  it('boundary fits managed policy limits', () => {
    expect(JSON.stringify(compileBoundary(ctx, boundary)).length).toBeLessThan(6144);
  });
});

describe('computeDrift', () => {
  const desired = compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms });
  const observed = (p: Partial<ObservedRole> = {}): ObservedRole => ({
    exists: true, roleArn: desired.roleArn, roleId: 'AROAEXAMPLE1', path: desired.path,
    trustPolicy: encodeURIComponent(JSON.stringify(desired.trustPolicy)), boundaryArn: desired.boundaryPolicyArn,
    inlinePolicies: { 'acp-workload': encodeURIComponent(JSON.stringify(desired.inlinePolicy)) }, attachedPolicyArns: [], tags: desired.tags, complete: true, observedAt: 'now', ...p,
  });
  it('reports in sync for identical URL-encoded documents', () => {
    expect(computeDrift(desired, observed(), 'AROAEXAMPLE1')).toEqual({ status: 'in_sync', critical: false, findings: [] });
  });
  it('detects deletion, recreation, boundary removal and extra policies as critical', () => {
    expect(computeDrift(desired, observed({ exists: false })).critical).toBe(true);
    expect(computeDrift(desired, observed({ roleId: 'AROANEW' }), 'AROAEXAMPLE1').findings[0]!.code).toBe('role_recreated');
    expect(computeDrift(desired, observed({ boundaryArn: null })).findings.map((f) => f.code)).toContain('boundary_missing');
    expect(computeDrift(desired, observed({ attachedPolicyArns: ['arn:aws:iam::aws:policy/AdministratorAccess'] })).critical).toBe(true);
    const tampered = { ...desired.inlinePolicy, Statement: desired.inlinePolicy.Statement.filter((s) => s.Sid !== 'DenyDirectInference') };
    expect(computeDrift(desired, observed({ inlinePolicies: { 'acp-workload': tampered } })).findings[0]!.code).toBe('inline_policy_mismatch');
  });
  it('marks incomplete observation unverified', () => {
    expect(computeDrift(desired, observed({ complete: false })).status).toBe('unverified');
  });
  it('normalises single-string actions', () => {
    expect(normalisePolicy({ Version: '2012-10-17', Statement: { Effect: 'Allow', Action: 'a:b', Resource: '*' } })).toEqual(
      normalisePolicy({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['a:b'], Resource: ['*'] }] }),
    );
  });
  it('builds scoped PassRole statements only for exact role ARNs', () => {
    expect(scopedPassRoleStatement([desired.roleArn]).Condition).toEqual({ StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } });
    expect(() => scopedPassRoleStatement(['arn:aws:iam::123456789012:role/*'])).toThrow();
  });
});

describe('normalisePolicy robustness', () => {
  it('handles empty and malformed observed documents', () => {
    expect(normalisePolicy({})).toEqual({ Version: undefined, Statement: [] });
    expect(normalisePolicy({ Statement: [null, 'x'] })).toEqual({ Version: undefined, Statement: [] });
  });
});
