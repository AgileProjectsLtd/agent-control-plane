// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { AgentPermissionsDocument, PermissionsBoundaryDocument } from '@acp/contracts';
import {
  DENIED_ESCALATION_ACTIONS,
  IamCompileError,
  boundaryPolicyName,
  compileBoundary,
  compileWorkloadRole,
  computeDrift,
  decodePolicyDocument,
  normalisePolicy,
  policyHash,
  policySize,
  scopedPassRoleStatement,
  stableStringify,
  validateArn,
  workloadRoleName,
  workloadRolePath,
  type CompileInput,
  type ObservedRole,
} from '../src/index';

const ctx = { partition: 'aws', accountId: '123456789012', region: 'us-east-1', installationName: 'acp', agentApiId: 'abc123defg', tablePrefix: 'acp-acp-', secretPrefix: 'acp/acp/' };
const boundary: PermissionsBoundaryDocument = {
  kind: 'PermissionsBoundary',
  schemaVersion: 1,
  id: 'workload-boundary',
  allowedCapabilities: ['acp-agent-api', 'logs-write', 'xray-write', 's3-read', 'dynamodb-read', 'sqs-consume', 'bedrock-invoke'],
  deniedServicePrefixes: ['ses', 'iam'],
} as PermissionsBoundaryDocument;
const perms = (grants: AgentPermissionsDocument['grants']): AgentPermissionsDocument =>
  ({ kind: 'AgentPermissions', schemaVersion: 1, id: 'p', agentId: 'agent-1', grants }) as AgentPermissionsDocument;
const compile = (over: Partial<CompileInput> = {}) => compileWorkloadRole({ ctx, agentId: 'agent-1', stage: 'production', boundary, ...over });
const problemsOf = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    if (e instanceof IamCompileError) return e.problems;
    throw e;
  }
  return [];
};

describe('validateArn', () => {
  it('accepts exact ARNs and checks service and partition', () => {
    expect(validateArn('arn:aws:sqs:us-east-1:123456789012:queue')).toBeNull();
    expect(validateArn('arn:aws:sqs:us-east-1:123456789012:queue', 'sqs', ctx)).toBeNull();
    expect(validateArn('arn:aws:s3:::my-bucket/prefix/key', 's3', ctx)).toBeNull();
    expect(validateArn('arn:aws:sqs:us-east-1:123456789012:queue', 'dynamodb')).toBe('expected dynamodb ARN: arn:aws:sqs:us-east-1:123456789012:queue');
    expect(validateArn('arn:aws-us-gov:sqs:us-gov-west-1:123456789012:q', undefined, ctx)).toBe('ARN partition aws-us-gov does not match installation partition aws');
  });

  it('rejects wildcards of either kind', () => {
    expect(validateArn('arn:aws:sqs:us-east-1:123456789012:q?')).toBe('wildcards are not permitted: arn:aws:sqs:us-east-1:123456789012:q?');
    expect(validateArn('arn:aws:s3:::b*')).toMatch(/^wildcards are not permitted/);
  });

  it.each(['not-an-arn', 'arn:aws:sqs:us-east-1:1234:queue', 'arn:other:sqs:us-east-1:123456789012:q', 'arn:aws:SQS:us-east-1:123456789012:q', 'arn:aws:sqs:us-east-1:123456789012:'])(
    'rejects malformed ARN %s',
    (arn) => {
      expect(validateArn(arn)).toBe(`malformed ARN: ${arn}`);
    },
  );

  it.each(['arn:aws:s3:::Upper-Case', 'arn:aws:s3:::ab', 'arn:aws:s3:us-east-1::bucket-name', 'arn:aws:s3:::-bad-start'])('rejects malformed S3 ARN %s', (arn) => {
    expect(validateArn(arn, 's3')).toBe(`malformed S3 ARN: ${arn}`);
  });
});

describe('naming helpers', () => {
  it('names roles, paths and the boundary deterministically', () => {
    expect(workloadRoleName('acp', 'agent-1', 'sandbox')).toBe('acp-acp-agent-1-sbx');
    expect(workloadRoleName('acp', 'agent-1', 'production')).toBe('acp-acp-agent-1-prod');
    expect(workloadRolePath('demo')).toBe('/acp/demo/workloads/');
    expect(boundaryPolicyName('demo')).toBe('acp-demo-workload-boundary');
  });

  it('keeps names of exactly 64 characters and hashes longer ones', () => {
    const agent64 = 'a'.repeat(64 - 'acp-acp--prod'.length);
    expect(workloadRoleName('acp', agent64, 'production')).toHaveLength(64);
    expect(workloadRoleName('acp', agent64, 'production')).toBe(`acp-acp-${agent64}-prod`);
    const longer = workloadRoleName('acp', `${agent64}b`, 'production');
    expect(longer).toHaveLength(64);
    expect(longer).toMatch(/-[0-9a-f]{8}$/);
    expect(workloadRoleName('acp', `${agent64}c`, 'production')).not.toBe(longer);
  });
});

describe('stableStringify / policyHash / policySize', () => {
  it('sorts keys recursively and keeps array order', () => {
    expect(stableStringify({ b: [2, { d: 1, c: null }], a: 'x' })).toBe('{"a":"x","b":[2,{"c":null,"d":1}]}');
    expect(stableStringify(null)).toBe('null');
    expect(policyHash({ a: 1, b: 2 })).toBe(policyHash({ b: 2, a: 1 }));
    expect(policyHash([1, 2])).not.toBe(policyHash([2, 1]));
    expect(policySize({ Version: '2012-10-17', Statement: [] })).toBe('{"Version":"2012-10-17","Statement":[]}'.length);
  });
});

describe('compileBoundary', () => {
  it('includes only the allowed capabilities', () => {
    const doc = compileBoundary(ctx, { ...boundary, allowedCapabilities: ['acp-agent-api', 'sqs-consume'] } as PermissionsBoundaryDocument);
    expect(doc.Statement.map((s) => s.Sid)).toEqual(['AllowAcpAgentApi', 'CeilingSqsConsume', 'DenyDirectInference', 'DenyAsyncInference', 'DenyEscalationAndMediatedServices', 'DenyAcpInternalState']);
  });

  it('names every ceiling statement and adds denied prefixes once, sorted', () => {
    const doc = compileBoundary(ctx, boundary);
    expect(doc.Statement.map((s) => s.Sid)).toEqual([
      'AllowAcpAgentApi',
      'AllowLogs',
      'AllowXRay',
      'CeilingBedrockInvoke',
      'CeilingS3Read',
      'CeilingDynamodbRead',
      'CeilingSqsConsume',
      'DenyDirectInference',
      'DenyAsyncInference',
      'DenyEscalationAndMediatedServices',
      'DenyAcpInternalState',
    ]);
    const esc = doc.Statement.find((s) => s.Sid === 'DenyEscalationAndMediatedServices')!.Action;
    expect(esc.filter((a) => a === 'iam:*')).toHaveLength(1);
    expect(esc).toEqual([...esc].sort());
  });

  it('works without denied service prefixes', () => {
    const { deniedServicePrefixes: _omit, ...rest } = boundary;
    const doc = compileBoundary(ctx, rest as PermissionsBoundaryDocument);
    expect(doc.Statement.find((s) => s.Sid === 'DenyEscalationAndMediatedServices')!.Action).toEqual([...DENIED_ESCALATION_ACTIONS].sort());
  });

  it('refuses a boundary larger than the managed policy limit', () => {
    const deniedServicePrefixes = Array.from({ length: 400 }, (_, i) => `service-${i}`);
    const err = (() => {
      try {
        compileBoundary(ctx, { ...boundary, deniedServicePrefixes } as PermissionsBoundaryDocument);
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(err).toBeInstanceOf(IamCompileError);
    expect((err as IamCompileError).problems[0]).toMatch(/^boundary policy is \d+ characters; limit 6144$/);
    expect((err as IamCompileError).name).toBe('IamCompileError');
  });
});

describe('compileWorkloadRole validation', () => {
  it('reports every installation problem at once', () => {
    expect(problemsOf(() => compile({ ctx: { ...ctx, accountId: '12345', agentApiId: 'BAD!' }, functionNamePrefix: 'bad prefix' }))).toEqual([
      'invalid account id',
      'invalid agent API id',
      'invalid function name prefix',
    ]);
  });

  it('defaults the function prefix per stage and honours an explicit one', () => {
    const logs = (r: ReturnType<typeof compile>) => r.inlinePolicy.Statement.find((s) => s.Sid === 'OwnLogs')!.Resource;
    expect(logs(compile())).toEqual([
      'arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/agent-1-prod*',
      'arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/agent-1-prod*:*',
    ]);
    expect(logs(compile({ stage: 'sandbox' }))[0]).toBe('arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/agent-1-sbx*');
    expect(logs(compile({ functionNamePrefix: 'custom_fn' }))[0]).toBe('arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/custom_fn*');
  });

  it('rejects unsupported capabilities and non-direct grants', () => {
    const p = perms([
      { capability: 'ec2-admin' as never, mode: 'direct', resources: ['arn:aws:ec2:us-east-1:123456789012:instance/i-1'], stages: ['production'] },
      { capability: 'sqs-consume', mode: 'mediated' as never, resources: ['arn:aws:sqs:us-east-1:123456789012:q'], stages: ['production'] },
    ]);
    expect(problemsOf(() => compile({ permissions: p }))).toEqual(['grant 0: unsupported capability ec2-admin', 'grant 1: only direct read grants compile to IAM']);
  });

  it('skips grants for other stages before validating them', () => {
    const p = perms([{ capability: 'ec2-admin' as never, mode: 'direct', resources: ['*'], stages: ['sandbox'] }]);
    expect(problemsOf(() => compile({ permissions: p }))).toEqual([]);
  });

  it('does not add an object wildcard to S3 object ARNs and compiles every capability', () => {
    const p = perms([
      { capability: 's3-read', mode: 'direct', resources: ['arn:aws:s3:::bucket-name/key.json'], stages: ['production'] },
      { capability: 'dynamodb-read', mode: 'direct', resources: ['arn:aws:dynamodb:us-east-1:123456789012:table/Orders'], stages: ['production'] },
      { capability: 'sqs-consume', mode: 'direct', resources: ['arn:aws:sqs:us-east-1:123456789012:orders'], stages: ['production', 'sandbox'] },
    ]);
    const r = compile({ permissions: p });
    const grants = r.inlinePolicy.Statement.filter((s) => s.Sid.startsWith('Grant'));
    expect(grants.map((g) => [g.Sid, g.Resource])).toEqual([
      ['Grant0sread', ['arn:aws:s3:::bucket-name/key.json']],
      ['Grant1dynamodbread', ['arn:aws:dynamodb:us-east-1:123456789012:table/Orders']],
      ['Grant2sqsconsume', ['arn:aws:sqs:us-east-1:123456789012:orders']],
    ]);
  });

  it('refuses an inline policy larger than the IAM limit', () => {
    const resources = Array.from({ length: 50 }, (_, i) => `arn:aws:sqs:us-east-1:123456789012:${'q'.repeat(150)}-${i}`);
    const p = perms([{ capability: 'sqs-consume', mode: 'direct', resources, stages: ['production'] }]);
    const problems = problemsOf(() => compile({ permissions: p }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^inline policy is \d+ characters; limit 10240$/);
  });

  it('ignores an empty model list and requires no bedrock capability for it', () => {
    const r = compile({ models: [], boundary: { ...boundary, allowedCapabilities: ['acp-agent-api'] } as PermissionsBoundaryDocument });
    expect(r.inlinePolicy.Statement.some((s) => s.Sid.startsWith('ApprovedModel'))).toBe(false);
  });

  it('rejects foundation-model ARNs from another partition', () => {
    const models = [{ ref: 'cn', foundationModelArns: ['arn:aws-cn:bedrock:cn-north-1::foundation-model/m'] }];
    expect(problemsOf(() => compile({ models }))).toEqual(['model cn: malformed foundation-model ARN arn:aws-cn:bedrock:cn-north-1::foundation-model/m']);
  });

  it('accepts application inference profiles in this account', () => {
    const profile = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123';
    const r = compile({ models: [{ ref: 'app', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/m'], inferenceProfileArn: profile }] });
    expect(r.inlinePolicy.Statement.find((s) => s.Sid === 'ApprovedModelProfile0')!.Resource).toEqual([profile]);
  });

  it('merges and sorts direct model ARNs across grants', () => {
    const r = compile({
      models: [
        { ref: 'b', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/zeta', 'arn:aws:bedrock:us-east-1::foundation-model/alpha'], inferenceProfileArn: null },
        { ref: 'a', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/alpha'] },
      ],
    });
    expect(r.inlinePolicy.Statement.find((s) => s.Sid === 'ApprovedModels')!.Resource).toEqual([
      'arn:aws:bedrock:us-east-1::foundation-model/alpha',
      'arn:aws:bedrock:us-east-1::foundation-model/zeta',
    ]);
  });

  it('builds the boundary ARN and trust policy from the installation', () => {
    const r = compile({ ctx: { ...ctx, partition: 'aws-us-gov', installationName: 'gov' } });
    expect(r.boundaryPolicyArn).toBe('arn:aws-us-gov:iam::123456789012:policy/acp/gov/acp-gov-workload-boundary');
    expect(r.roleArn).toBe('arn:aws-us-gov:iam::123456789012:role/acp/gov/workloads/acp-gov-agent-1-prod');
    expect(r.trustPolicy.Statement[0]).not.toHaveProperty('Resource');
  });
});

describe('decodePolicyDocument / normalisePolicy', () => {
  it('passes objects through and decodes URL-encoded or plain JSON strings', () => {
    const doc = { Version: '2012-10-17', Statement: [] };
    expect(decodePolicyDocument(doc)).toBe(doc);
    expect(decodePolicyDocument(encodeURIComponent(JSON.stringify(doc)))).toEqual(doc);
    expect(decodePolicyDocument(JSON.stringify({ Sid: '100%' }))).toEqual({ Sid: '100%' });
  });

  it('throws on strings that are not JSON in either form', () => {
    expect(() => decodePolicyDocument('not json')).toThrow(SyntaxError);
  });

  it('returns non-object documents unchanged', () => {
    expect(normalisePolicy(undefined)).toBeUndefined();
    expect(normalisePolicy(null)).toBeNull();
    expect(normalisePolicy('"text"')).toBe('text');
    expect(normalisePolicy('42')).toBe(42);
  });

  it('normalises principals, missing resources and statement ids', () => {
    expect(normalisePolicy({ Version: 'v', Statement: [{ Effect: 'Allow', Action: ['b', 'a'], Principal: { Service: 'lambda.amazonaws.com' } }] })).toEqual({
      Version: 'v',
      Statement: [{ Sid: null, Effect: 'Allow', Action: ['a', 'b'], Resource: null, Principal: { Service: ['lambda.amazonaws.com'] }, Condition: null }],
    });
  });
});

describe('computeDrift', () => {
  const desired = compile();
  const observed = (p: Partial<ObservedRole> = {}): ObservedRole => ({
    exists: true,
    roleArn: desired.roleArn,
    roleId: 'AROA1',
    path: desired.path,
    trustPolicy: desired.trustPolicy,
    boundaryArn: desired.boundaryPolicyArn,
    inlinePolicies: { 'acp-workload': desired.inlinePolicy },
    attachedPolicyArns: [],
    tags: desired.tags,
    complete: true,
    observedAt: '2026-01-01T00:00:00Z',
    ...p,
  });
  const codes = (o: ObservedRole, prev?: string) => computeDrift(desired, o, prev).findings.map((f) => f.code);

  it('is in sync for an identical role, even without a previous role id', () => {
    expect(computeDrift(desired, observed())).toEqual({ status: 'in_sync', critical: false, findings: [] });
    expect(codes(observed({ roleId: undefined }), 'AROA1')).toEqual([]);
  });

  it('reports a missing role and an incomplete observation together', () => {
    expect(computeDrift(desired, observed({ exists: false, complete: false }))).toEqual({
      status: 'drifted',
      critical: true,
      findings: [
        { code: 'observation_incomplete', severity: 'warning', detail: 'IAM observation incomplete; capability marked unverified' },
        { code: 'role_missing', severity: 'critical', detail: `role ${desired.roleName} not found` },
      ],
    });
  });

  it('flags a different boundary', () => {
    const r = computeDrift(desired, observed({ boundaryArn: 'arn:aws:iam::123456789012:policy/other' }));
    expect(r.findings).toEqual([{ code: 'boundary_mismatch', severity: 'critical', detail: `boundary arn:aws:iam::123456789012:policy/other differs from ${desired.boundaryPolicyArn}` }]);
  });

  it('flags a changed trust policy', () => {
    const trust = structuredClone(desired.trustPolicy) as unknown as { Statement: Record<string, unknown>[] };
    trust.Statement[0]!.Principal = { AWS: 'arn:aws:iam::999999999999:root' };
    expect(codes(observed({ trustPolicy: trust }))).toEqual(['trust_mismatch']);
  });

  it('flags missing, extra and attached policies', () => {
    expect(codes(observed({ inlinePolicies: {} }))).toEqual(['inline_policy_missing']);
    expect(codes(observed({ inlinePolicies: { 'acp-workload': desired.inlinePolicy, backdoor: {} } }))).toEqual(['unexpected_inline_policy']);
    expect(codes(observed({ attachedPolicyArns: ['arn:aws:iam::aws:policy/ReadOnlyAccess', 'arn:aws:iam::aws:policy/PowerUserAccess'] }))).toEqual([
      'unexpected_attached_policy',
      'unexpected_attached_policy',
    ]);
  });

  it('treats ownership tag changes as a non-critical drift', () => {
    for (const tags of [{ ...desired.tags, 'acp:managed': 'false' }, { ...desired.tags, 'acp:agent-id': 'someone-else' }, {}]) {
      expect(computeDrift(desired, observed({ tags }))).toEqual({
        status: 'drifted',
        critical: false,
        findings: [{ code: 'ownership_tag_missing', severity: 'warning', detail: 'ACP ownership tags missing or changed' }],
      });
    }
  });

  it('is unverified only when incompleteness is the sole finding', () => {
    expect(computeDrift(desired, observed({ complete: false })).status).toBe('unverified');
    expect(computeDrift(desired, observed({ complete: false, tags: {} })).status).toBe('drifted');
  });
});

describe('scopedPassRoleStatement', () => {
  it('rejects non-IAM ARNs and accepts an empty list', () => {
    expect(() => scopedPassRoleStatement(['arn:aws:sqs:us-east-1:123456789012:q'])).toThrow('expected iam ARN');
    expect(scopedPassRoleStatement([]).Resource).toEqual([]);
  });
});

describe('computeDrift with a missing trust policy', () => {
  it('reports trust_mismatch instead of throwing when the observed role has no trust policy', () => {
    const desired = compile();
    const observed: ObservedRole = {
      exists: true,
      roleArn: desired.roleArn,
      roleId: 'AROA1',
      path: desired.path,
      trustPolicy: undefined as never,
      boundaryArn: desired.boundaryPolicyArn,
      inlinePolicies: { 'acp-workload': desired.inlinePolicy },
      attachedPolicyArns: [],
      tags: desired.tags,
      complete: true,
      observedAt: '2026-01-01T00:00:00Z',
    };
    const r = computeDrift(desired, observed);
    expect(r).toMatchObject({ status: 'drifted', critical: true });
    expect(r.findings.map((f) => f.code)).toEqual(['trust_mismatch']);
  });
});
