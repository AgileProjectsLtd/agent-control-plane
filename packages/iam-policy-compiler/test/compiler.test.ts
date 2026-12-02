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
  it('explicitly denies direct inference including streaming and async paths', () => {
    const deny = role.inlinePolicy.Statement.find((s) => s.Sid === 'DenyDirectInference')!;
    expect(deny.Effect).toBe('Deny');
    for (const a of ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream', 'bedrock:Converse', 'bedrock:ConverseStream', 'bedrock:StartAsyncInvoke', 'bedrock:CreateModelInvocationJob']) expect(deny.Action).toContain(a);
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
