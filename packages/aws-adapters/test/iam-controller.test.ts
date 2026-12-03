// SPDX-License-Identifier: Apache-2.0
// Additional IAM controller branches (validation, update paths, observation) with fake clients.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { loadConfigDirectory } from '@acp/config';
import type { AgentPermissionsDocument, PermissionsBoundaryDocument } from '@acp/contracts';
import { compileWorkloadRole } from '@acp/iam-policy-compiler';
import { AwsIamController, IamControllerClient, IamRequestRejected, validateDesired } from '../src/index';

type Cmd = { constructor: { name: string }; input: Record<string, any> };
const stub = (fn: (c: Cmd) => unknown) => {
  const calls: Cmd[] = [];
  return {
    calls,
    names: () => calls.map((c) => c.constructor.name),
    send: async (c: object) => {
      calls.push(c as Cmd);
      const r = fn(c as Cmd);
      if (r instanceof Error) throw r;
      return (await r) as Record<string, unknown>;
    },
  };
};
const err = (name: string) => Object.assign(new Error(name), { name });

const loaded = loadConfigDirectory(join(__dirname, '../../../config/defaults'));
const boundary = loaded.documents.get('permissions-boundary')!.data as unknown as PermissionsBoundaryDocument;
const perms = loaded.documents.get('permissions.invoice-review-permissions')!.data as unknown as AgentPermissionsDocument;
const ictx = { partition: 'aws', accountId: '123456789012', region: 'us-east-1', installationName: 'acp', agentApiId: 'abc123defg', tablePrefix: 'acp-acp-', secretPrefix: 'acp/acp/' };
const desired = compileWorkloadRole({ ctx: ictx, agentId: 'invoice-review', stage: 'sandbox', boundary, permissions: perms });
const cfg = { installationName: 'acp', accountId: '123456789012', partition: 'aws', boundaryPolicyArn: desired.boundaryPolicyArn };
type Desired = typeof desired;
const rejection = (f: (d: Desired) => void) => {
  const d = structuredClone(desired);
  f(d);
  try {
    validateDesired(d, cfg);
  } catch (e) {
    expect(e).toBeInstanceOf(IamRequestRejected);
    return (e as Error).message;
  }
  return '';
};

describe('validateDesired', () => {
  it('names each tag and ownership problem', () => {
    expect(rejection((d) => (d.tags['acp:agent-id'] = 'Bad_Id'))).toMatch(/invalid acp:agent-id tag/);
    expect(rejection((d) => (d.tags['acp:stage'] = 'staging'))).toMatch(/invalid acp:stage tag/);
    expect(rejection((d) => (d.tags['acp:managed'] = 'false'))).toMatch(/ownership tags missing/);
    expect(rejection((d) => (d.tags['acp:installation'] = 'other'))).toMatch(/ownership tags missing/);
    expect(rejection((d) => ((d as { tags?: unknown }).tags = undefined))).toMatch(/acp:agent-id/);
  });

  it('checks ARN, inline policy name, escalation deny, wildcard resources and size', () => {
    expect(rejection((d) => (d.roleArn = 'arn:aws:iam::999999999999:role/x'))).toMatch(/role ARN mismatch/);
    expect(rejection((d) => (d.inlinePolicyName = 'other'))).toMatch(/unexpected inline policy name/);
    expect(rejection((d) => (d.inlinePolicy.Statement = d.inlinePolicy.Statement.filter((s) => s.Sid !== 'DenyEscalationAndMediatedServices')))).toMatch(/required escalation deny missing/);
    expect(rejection((d) => d.inlinePolicy.Statement.push({ Sid: 'w', Effect: 'Allow', Action: 's3:GetObject', Resource: '*' } as never))).toMatch(/wildcard-only resources/);
    expect(rejection((d) => d.inlinePolicy.Statement.push({ Sid: 'w', Effect: 'Allow', Action: ['dynamodb:GetItem'], Resource: ['arn:aws:dynamodb:us-east-1:123456789012:*'] }))).toMatch(/wildcard-only resources/);
    expect(rejection((d) => d.inlinePolicy.Statement.push({ Sid: 'big', Effect: 'Allow', Action: ['s3:GetObject'], Resource: Array.from({ length: 200 }, (_, i) => `arn:aws:s3:::acp-acp-bucket/${'k'.repeat(40)}${i}`) }))).toMatch(/inline policy too large/);
    // Deny statements may use wildcards.
    expect(rejection((d) => d.inlinePolicy.Statement.push({ Sid: 'extra-deny', Effect: 'Deny', Action: 'iam:*', Resource: '*' } as never))).toBe('');
  });

  it('requires the deny statements even when the policy has no statements or uses a string action', () => {
    const missing = rejection((d) => ((d as { inlinePolicy: unknown }).inlinePolicy = { Version: '2012-10-17' }));
    expect(missing).toMatch(/required deny of .* missing/);
    expect(missing).toMatch(/required escalation deny missing/);
    const single = rejection((d) => {
      const deny = d.inlinePolicy.Statement.find((s) => s.Sid === 'DenyDirectInference')!;
      (deny as { Action: unknown }).Action = 'bedrock:InvokeModel';
    });
    expect(single).toMatch(/required deny of/);
    expect(single).not.toMatch(/required deny of bedrock:InvokeModel missing/);
  });

  it('reports every problem at once', () => {
    const msg = rejection((d) => {
      d.path = '/';
      d.inlinePolicyName = 'x';
    });
    expect(msg.split('; ')).toEqual(expect.arrayContaining(['role path outside the ACP workload path', 'unexpected inline policy name']));
  });
});

describe('AwsIamController.apply', () => {
  const existingRole = (over: Record<string, unknown> = {}) => ({
    Role: {
      RoleName: desired.roleName,
      Path: desired.path,
      Arn: desired.roleArn,
      RoleId: 'AROAEXAMPLE',
      Tags: [
        { Key: 'acp:managed', Value: 'true' },
        { Key: 'acp:installation', Value: 'acp' },
      ],
      PermissionsBoundary: { PermissionsBoundaryArn: desired.boundaryPolicyArn },
      ...over,
    },
  });
  const client = (role: () => unknown) =>
    stub((c) => {
      if (c.constructor.name === 'GetRoleCommand') return role();
      if (c.constructor.name.startsWith('List')) return {};
      return {};
    });

  it('validates before any IAM call', async () => {
    const c = client(() => existingRole());
    await expect(new AwsIamController(cfg, c).apply({ ...desired, path: '/' })).rejects.toBeInstanceOf(IamRequestRejected);
    expect(c.calls).toHaveLength(0);
  });

  it('updates an owned role and only resets the boundary when it differs', async () => {
    const same = client(() => existingRole());
    await new AwsIamController(cfg, same).apply(desired);
    expect(same.names().slice(0, 4)).toEqual(['GetRoleCommand', 'UpdateAssumeRolePolicyCommand', 'TagRoleCommand', 'PutRolePolicyCommand']);
    const drifted = client(() => existingRole({ PermissionsBoundary: undefined }));
    await new AwsIamController(cfg, drifted).apply(desired);
    expect(drifted.names()).toContain('PutRolePermissionsBoundaryCommand');
    expect(drifted.calls.find((c) => c.constructor.name === 'PutRolePermissionsBoundaryCommand')!.input).toEqual({ RoleName: desired.roleName, PermissionsBoundary: desired.boundaryPolicyArn });
  });

  it('refuses roles outside the workload path and propagates unexpected IAM errors', async () => {
    await expect(new AwsIamController(cfg, client(() => existingRole({ Path: '/other/' }))).apply(desired)).rejects.toThrow(/outside the ACP workload path/);
    await expect(new AwsIamController(cfg, client(() => existingRole({ Tags: undefined }))).apply(desired)).rejects.toThrow(/not owned by this ACP installation/);
    await expect(new AwsIamController(cfg, client(() => err('AccessDenied'))).apply(desired)).rejects.toThrow('AccessDenied');
  });

  it('creates a missing role (NoSuchEntity variant) with tags and a one-hour session limit', async () => {
    let created = false;
    const c = stub((x) => {
      if (x.constructor.name === 'GetRoleCommand') return created ? existingRole() : err('NoSuchEntity');
      if (x.constructor.name === 'CreateRoleCommand') created = true;
      return {};
    });
    await new AwsIamController(cfg, c).apply(desired);
    const create = c.calls.find((x) => x.constructor.name === 'CreateRoleCommand')!.input;
    expect(create).toMatchObject({ RoleName: desired.roleName, Path: desired.path, MaxSessionDuration: 3600, PermissionsBoundary: desired.boundaryPolicyArn });
    expect(create.Tags).toEqual(Object.entries(desired.tags).map(([Key, Value]) => ({ Key, Value })));
    expect(create.Description).toBe('Agent Control Plane workload role for invoice-review (sandbox)');
  });
});

describe('AwsIamController.observe', () => {
  it('treats an empty GetRole response as absent and rethrows unexpected errors', async () => {
    expect(await new AwsIamController(cfg, stub(() => ({}))).observe('r')).toMatchObject({ exists: false, complete: true });
    await expect(new AwsIamController(cfg, stub(() => err('Throttling'))).observe('r')).rejects.toThrow('Throttling');
  });

  it('pages attached policies and tags, and marks failed listings incomplete', async () => {
    const pages = stub((c) => {
      switch (c.constructor.name) {
        case 'GetRoleCommand':
          return { Role: { Arn: 'arn', RoleId: 'id', Path: '/p/', AssumeRolePolicyDocument: encodeURIComponent('{"Version":"2012-10-17","Statement":[]}') } };
        case 'ListRolePoliciesCommand':
          return { PolicyNames: [] };
        case 'ListAttachedRolePoliciesCommand':
          return c.input.Marker ? { AttachedPolicies: [{ PolicyArn: 'arn:p2' }, {}] } : { AttachedPolicies: [{ PolicyArn: 'arn:p1' }], IsTruncated: true, Marker: 'm' };
        case 'ListRoleTagsCommand':
          return c.input.Marker ? { Tags: [{ Key: 'b', Value: '2' }] } : { Tags: [{ Key: 'a', Value: '1' }], IsTruncated: true, Marker: 'm' };
      }
      return err('unexpected');
    });
    const o = await new AwsIamController(cfg, pages).observe('r');
    expect(o).toMatchObject({ exists: true, roleArn: 'arn', roleId: 'id', path: '/p/', boundaryArn: null, attachedPolicyArns: ['arn:p1', 'arn:p2'], tags: { a: '1', b: '2' }, inlinePolicies: {}, complete: true });
    expect(o.trustPolicy).toEqual({ Version: '2012-10-17', Statement: [] });

    const failing = stub((c) => (c.constructor.name === 'GetRoleCommand' ? { Role: { Arn: 'arn' } } : err('AccessDenied')));
    const f = await new AwsIamController(cfg, failing).observe('r');
    expect(f).toMatchObject({ exists: true, complete: false, inlinePolicies: {}, attachedPolicyArns: [], tags: {} });
  });
});

describe('IamControllerClient', () => {
  it('surfaces Lambda function errors with a bounded payload excerpt', async () => {
    const client = stub(() => ({ FunctionError: 'Unhandled', Payload: Buffer.from(JSON.stringify({ errorMessage: 'x'.repeat(2000) })) }));
    const e = await new IamControllerClient('fn', client).observe('r').catch((x) => x);
    expect(e.message.startsWith('iam-controller failed: {"errorMessage":"xxx')).toBe(true);
    expect(e.message.length).toBe('iam-controller failed: '.length + 500);
    expect(client.calls[0]!.input).toMatchObject({ FunctionName: 'fn', InvocationType: 'RequestResponse' });
    expect(JSON.parse(Buffer.from(client.calls[0]!.input.Payload).toString())).toEqual({ op: 'observe', roleName: 'r' });
  });

  it('rejects empty or incomplete responses', async () => {
    await expect(new IamControllerClient('fn', stub(() => ({}))).observe('r')).rejects.toThrow(SyntaxError);
    await expect(new IamControllerClient('fn', stub(() => ({ Payload: Buffer.from('{"ok":true}') }))).observe('r', '/p/')).rejects.toThrow('iam-controller rejected request: unknown');
  });

  it('constructs a default Lambda client without calling it', () => {
    expect(() => new IamControllerClient('fn')).not.toThrow();
    expect(() => new AwsIamController(cfg)).not.toThrow();
  });
});

describe('validateDesired with a malformed inline policy', () => {
  it('rejects a missing inline policy or non-object statements with IamRequestRejected, not a TypeError', () => {
    for (const inlinePolicy of [undefined, null, {}, { Statement: 'x' }, { ...desired.inlinePolicy, Statement: [...desired.inlinePolicy.Statement, null] }]) {
      expect(() => validateDesired({ ...desired, inlinePolicy } as never, cfg)).toThrow(IamRequestRejected);
    }
  });
});
