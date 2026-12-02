import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { loadConfigDirectory } from '@acp/config';
import type { AgentPermissionsDocument, PermissionsBoundaryDocument } from '@acp/contracts';
import { AcpError, ProviderAmbiguousError, ProviderRejectedError } from '@acp/core';
import { compileWorkloadRole } from '@acp/iam-policy-compiler';
import {
  AwsIamController,
  BedrockConverseProvider,
  BedrockModelInspector,
  CognitoDirectory,
  IamControllerClient,
  IamRequestRejected,
  LambdaDeploymentVerifier,
  S3BlobStore,
  SesEmailSender,
  SqsQueuePublisher,
  claimsFromAuthorizer,
  classifyBedrockError,
  installationFromEnv,
  parseFunctionArn,
  parseGroups,
  toHttpRequest,
  validateDesired,
} from '../src/index';

type Cmd = { constructor: { name: string }; input: Record<string, any> };
const stub = (fn: (c: Cmd) => unknown) => {
  const calls: Cmd[] = [];
  return {
    calls,
    send: async (c: object) => {
      calls.push(c as Cmd);
      const r = fn(c as Cmd);
      if (r instanceof Error) throw r;
      return (await r) as Record<string, unknown>;
    },
  };
};
const err = (name: string, status?: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });

describe('S3BlobStore', () => {
  it('writes conditionally and accepts identical existing content only', async () => {
    const objects = new Map<string, string>();
    const client = stub((c) => {
      if (c.constructor.name === 'PutObjectCommand') {
        expect(c.input.IfNoneMatch).toBe('*');
        if (objects.has(c.input.Key)) return err('PreconditionFailed', 412);
        objects.set(c.input.Key, c.input.Body);
        return {};
      }
      const v = objects.get(c.input.Key);
      return v === undefined ? err('NoSuchKey', 404) : { Body: { transformToString: async () => v } };
    });
    const s = new S3BlobStore('bucket', client);
    await s.putImmutable('config/a/1.md', 'one', 'text/markdown');
    await s.putImmutable('config/a/1.md', 'one', 'text/markdown');
    await expect(s.putImmutable('config/a/1.md', 'two', 'text/markdown')).rejects.toThrow(/refusing to overwrite/);
    expect(await s.get('config/a/1.md')).toBe('one');
    expect(await s.get('missing')).toBeUndefined();
    await expect(s.putImmutable('../escape', 'x', 'text/plain')).rejects.toThrow(/invalid object key/);
  });
});

describe('Bedrock', () => {
  const req = { modelId: 'anthropic.example-v1:0', messages: [{ role: 'user' as const, content: [{ text: 'hi' }] }], maxOutputTokens: 100, timeoutMs: 60000 };
  it('maps Converse output, usage classes and request id', async () => {
    const client = stub((c) => {
      expect(c.constructor.name).toBe('ConverseCommand');
      expect(c.input.inferenceConfig).toEqual({ maxTokens: 100 });
      return { output: { message: { content: [{ text: 'hello' }] } }, stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 2, cacheReadInputTokens: 5, cacheWriteInputTokens: 1 }, metrics: { latencyMs: 42 }, $metadata: { requestId: 'req-1' } };
    });
    const r = await new BedrockConverseProvider(client).invoke(req);
    expect(r).toMatchObject({ outputText: 'hello', stopReason: 'end_turn', latencyMs: 42, providerRequestId: 'req-1', usage: { inputTokens: 3, outputTokens: 2, cacheReadTokens: 5, cacheWriteTokens: 1 } });
  });
  it('uses an approved inference profile when configured', async () => {
    const client = stub((c) => ({ output: { message: { content: [{ text: c.input.modelId }] } }, usage: {} }));
    const r = await new BedrockConverseProvider(client).invoke({ ...req, inferenceProfileArn: 'arn:aws:bedrock:us-east-1:111111111111:inference-profile/x' });
    expect(r.effectiveModelId).toContain('inference-profile');
  });
  it('classifies errors for reservation handling', () => {
    expect(classifyBedrockError(err('ThrottlingException', 429))).toMatchObject({ throttled: true });
    expect(classifyBedrockError(err('AccessDeniedException', 403))).toBeInstanceOf(ProviderRejectedError);
    expect(classifyBedrockError(err('InternalServerException', 500))).toBeInstanceOf(ProviderAmbiguousError);
    expect(classifyBedrockError(err('ModelTimeoutException', 408))).toBeInstanceOf(ProviderAmbiguousError);
    expect(classifyBedrockError(new Error('socket hang up'))).toBeInstanceOf(ProviderAmbiguousError);
  });
  it('treats a client-side timeout as ambiguous', async () => {
    const client = { send: (_c: object, o?: { abortSignal?: AbortSignal }) => new Promise<Record<string, unknown>>((_r, rej) => o?.abortSignal?.addEventListener('abort', () => rej(err('AbortError')))) };
    await expect(new BedrockConverseProvider(client, 10).invoke(req)).rejects.toBeInstanceOf(ProviderAmbiguousError);
  });
  it('preflight uses metadata APIs only', async () => {
    const client = stub((c) => {
      expect(['GetFoundationModelCommand', 'GetInferenceProfileCommand']).toContain(c.constructor.name);
      return { modelDetails: { modelId: 'm', providerName: 'p', modelLifecycle: { status: 'ACTIVE' }, inputModalities: ['TEXT'], outputModalities: ['TEXT'], inferenceTypesSupported: ['ON_DEMAND'] } };
    });
    const r = await new BedrockModelInspector(() => client, 'us-east-1').preflight('m', 'us-east-1');
    expect(r.ok).toBe(true);
    const legacy = stub(() => ({ modelDetails: { modelLifecycle: { status: 'LEGACY' }, inputModalities: ['TEXT'], outputModalities: ['TEXT'], inferenceTypesSupported: ['ON_DEMAND'] } }));
    expect((await new BedrockModelInspector(() => legacy, 'us-east-1').preflight('m', 'us-east-1')).ok).toBe(false);
    const missing = stub(() => err('ResourceNotFoundException', 404));
    expect((await new BedrockModelInspector(() => missing, 'us-east-1').preflight('m', 'us-east-1')).ok).toBe(false);
  });
});

describe('SES, SQS, Lambda verifier', () => {
  it('sends with a fixed sender and maps definitive rejections to failed', async () => {
    const client = stub((c) => (c.input.Destination.ToAddresses[0] === 'bad@x.org' ? err('MessageRejected', 400) : { MessageId: 'm-1' }));
    const s = new SesEmailSender(client, 'cfg');
    expect(await s.send({ sender: 'a@x.org', recipient: 'b@x.org', subject: 's', body: 'b', idempotencyKey: 'apr_1:x' })).toEqual({ messageId: 'm-1' });
    expect(client.calls[0]!.input.ConfigurationSetName).toBe('cfg');
    expect(client.calls[0]!.input.EmailTags[0].Value).toBe('apr_1_x');
    const e = await s.send({ sender: 'a@x.org', recipient: 'bad@x.org', subject: 's', body: 'b', idempotencyKey: 'k' }).catch((x) => x);
    expect(e).toBeInstanceOf(AcpError);
    expect(e.status).toBeLessThan(500);
    const amb = new SesEmailSender(stub(() => err('InternalFailure', 500)));
    await expect(amb.send({ sender: 'a@x.org', recipient: 'b@x.org', subject: 's', body: 'b', idempotencyKey: 'k' })).rejects.not.toBeInstanceOf(AcpError);
  });
  it('publishes to the configured queue only', async () => {
    const client = stub(() => ({}));
    const q = new SqsQueuePublisher({ approvals: 'https://sqs/q' }, client);
    await q.publish('approvals', { type: 'approval.dispatch', id: 'x', payload: { approvalId: 'apr' } });
    expect(client.calls[0]!.input.QueueUrl).toBe('https://sqs/q');
    await expect(q.publish('telemetry', { type: 'telemetry.event', id: 'y', payload: {} })).rejects.toThrow(/not configured/);
  });
  it('observes a published Lambda version', async () => {
    const client = stub((c) => (c.input.Qualifier === '9' ? err('ResourceNotFoundException', 404) : { Configuration: { FunctionArn: 'arn:aws:lambda:us-east-1:111111111111:function:f:3', Version: '3', CodeSha256: 'abc=', Role: 'arn:aws:iam::111111111111:role/r', State: 'Active' } }));
    const v = new LambdaDeploymentVerifier(client);
    expect(await v.observeLambda('arn:aws:lambda:us-east-1:111111111111:function:f', '3')).toMatchObject({ version: '3', codeSha256: 'abc=', functionArn: 'arn:aws:lambda:us-east-1:111111111111:function:f' });
    expect(await v.observeLambda('arn:aws:lambda:us-east-1:111111111111:function:f', '9')).toBeUndefined();
  });
});

describe('Cognito directory', () => {
  it('invites by email without resend and manages groups', async () => {
    const groups = new Map<string, string[]>([['u-1', ['acp-ceo']]]);
    const client = stub((c) => {
      switch (c.constructor.name) {
        case 'AdminCreateUserCommand':
          expect(c.input.MessageAction).toBeUndefined();
          expect(c.input.DesiredDeliveryMediums).toEqual(['EMAIL']);
          groups.set('u-2', []);
          return { User: { Username: 'u-2', UserStatus: 'FORCE_CHANGE_PASSWORD' } };
        case 'AdminAddUserToGroupCommand':
          groups.get(c.input.Username)!.push(c.input.GroupName);
          return {};
        case 'AdminRemoveUserFromGroupCommand':
          groups.set(c.input.Username, groups.get(c.input.Username)!.filter((g) => g !== c.input.GroupName));
          return {};
        case 'AdminListGroupsForUserCommand':
          return { Groups: (groups.get(c.input.Username) ?? []).map((GroupName) => ({ GroupName })) };
        case 'AdminGetUserCommand':
          return groups.has(c.input.Username) ? { Username: c.input.Username, Enabled: true, UserStatus: 'CONFIRMED', UserAttributes: [{ Name: 'email', Value: 'x@y.org' }] } : err('UserNotFoundException', 400);
        case 'ListUsersCommand':
          return { Users: [...groups.keys()].map((Username) => ({ Username, Enabled: true, Attributes: [{ Name: 'email', Value: `${Username}@y.org` }] })) };
      }
      return err('Unexpected');
    });
    const d = new CognitoDirectory('pool', client);
    const u = await d.invite('new@y.org', ['acp-approvers']);
    expect(u).toMatchObject({ userId: 'u-2', groups: ['acp-approvers'] });
    expect((await d.setGroups('u-1', ['acp-cfo'])).groups).toEqual(['acp-cfo']);
    expect(await d.getUser('nobody')).toBeUndefined();
    expect((await d.listUsers()).length).toBe(2);
  });
});

describe('IAM controller', () => {
  const loaded = loadConfigDirectory(join(__dirname, '../../../config/defaults'));
  const boundary = loaded.documents.get('permissions-boundary')!.data as unknown as PermissionsBoundaryDocument;
  const perms = loaded.documents.get('permissions.invoice-review-permissions')!.data as unknown as AgentPermissionsDocument;
  const ictx = { partition: 'aws', accountId: '123456789012', region: 'us-east-1', installationName: 'acp', agentApiId: 'abc123defg', tablePrefix: 'acp-acp-', secretPrefix: 'acp/acp/' };
  const desired = compileWorkloadRole({ ctx: ictx, agentId: 'invoice-review', stage: 'production', boundary, permissions: perms });
  const cfg = { installationName: 'acp', accountId: '123456789012', partition: 'aws', boundaryPolicyArn: desired.boundaryPolicyArn };

  it('accepts a compiled desired state and rejects tampering', () => {
    expect(() => validateDesired(desired, cfg)).not.toThrow();
    const tamper = (f: (d: typeof desired) => void) => {
      const d = structuredClone(desired);
      f(d);
      return () => validateDesired(d, cfg);
    };
    expect(tamper((d) => (d.path = '/'))).toThrow(IamRequestRejected);
    expect(tamper((d) => (d.boundaryPolicyArn = 'arn:aws:iam::123456789012:policy/other'))).toThrow(/boundary/);
    expect(tamper((d) => d.inlinePolicy.Statement.push({ Sid: 'x', Effect: 'Allow', Action: ['bedrock:InvokeModel'], Resource: '*' }))).toThrow(/not permitted/);
    expect(tamper((d) => (d.inlinePolicy.Statement = d.inlinePolicy.Statement.filter((s) => s.Sid !== 'DenyDirectInference')))).toThrow(/required deny/);
    expect(tamper((d) => ((d.trustPolicy.Statement[0] as unknown as Record<string, unknown>).Principal = { AWS: '*' }))).toThrow(/trust/);
    expect(tamper((d) => (d.roleName = 'acp-acp-other-prod'))).toThrow(/role name/);
  });

  it('creates with the boundary, refuses foreign roles, and observes with pagination', async () => {
    const roles = new Map<string, Record<string, any>>();
    roles.set('foreign', { RoleName: 'foreign', Path: desired.path, Tags: [] });
    const client = stub((c) => {
      const n = c.constructor.name;
      if (n === 'GetRoleCommand') {
        const r = roles.get(c.input.RoleName);
        return r ? { Role: { Arn: `arn:aws:iam::123456789012:role${r.Path}${r.RoleName}`, RoleId: 'AROAEXAMPLE', AssumeRolePolicyDocument: encodeURIComponent(JSON.stringify(r.trust ?? {})), PermissionsBoundary: r.boundary ? { PermissionsBoundaryArn: r.boundary } : undefined, ...r } } : err('NoSuchEntityException', 404);
      }
      if (n === 'CreateRoleCommand') {
        expect(c.input.PermissionsBoundary).toBe(desired.boundaryPolicyArn);
        roles.set(c.input.RoleName, { RoleName: c.input.RoleName, Path: c.input.Path, trust: JSON.parse(c.input.AssumeRolePolicyDocument), boundary: c.input.PermissionsBoundary, Tags: c.input.Tags, inline: {} });
        return {};
      }
      if (n === 'PutRolePolicyCommand') {
        roles.get(c.input.RoleName)!.inline[c.input.PolicyName] = c.input.PolicyDocument;
        return {};
      }
      if (n === 'ListRolePoliciesCommand') {
        const names = Object.keys(roles.get(c.input.RoleName)!.inline ?? {});
        return c.input.Marker ? { PolicyNames: [], IsTruncated: false } : { PolicyNames: names, IsTruncated: true, Marker: 'm1' };
      }
      if (n === 'GetRolePolicyCommand') return { PolicyDocument: encodeURIComponent(roles.get(c.input.RoleName)!.inline[c.input.PolicyName]) };
      if (n === 'ListAttachedRolePoliciesCommand') return { AttachedPolicies: [] };
      if (n === 'UpdateAssumeRolePolicyCommand' || n === 'TagRoleCommand' || n === 'PutRolePermissionsBoundaryCommand') return {};
      if (n === 'ListRoleTagsCommand') return err('ThrottlingException', 400);
      return err(`unexpected ${n}`);
    });
    const ctl = new AwsIamController(cfg, client);
    const observed = await ctl.apply(desired);
    expect(observed.exists).toBe(true);
    expect(observed.inlinePolicies['acp-workload']).toEqual(desired.inlinePolicy);
    expect(observed.complete).toBe(false); // tag listing failed → incomplete, never assumed clean
    expect(client.calls.filter((c) => c.constructor.name === 'ListRolePoliciesCommand').length).toBe(2);
    await expect(ctl.apply({ ...desired })).resolves.toBeTruthy(); // idempotent update of an ACP-owned role
    expect(client.calls.some((c) => c.constructor.name === 'UpdateAssumeRolePolicyCommand')).toBe(true);
    roles.set(desired.roleName, { RoleName: desired.roleName, Path: desired.path, Tags: [], inline: {} }); // customer-owned, same name
    await expect(ctl.apply(desired)).rejects.toThrow(/not owned by this ACP installation/);
    expect((await ctl.observe('missing')).exists).toBe(false);
  });

  it('client delegates to the controller Lambda and surfaces rejections', async () => {
    const client = stub((c) => {
      const req = JSON.parse(Buffer.from(c.input.Payload).toString());
      return { Payload: Buffer.from(JSON.stringify(req.op === 'observe' ? { ok: true, observed: { exists: false } } : { ok: false, error: 'nope' })) };
    });
    const ic = new IamControllerClient('fn', client);
    expect(await ic.observe('r')).toEqual({ exists: false });
    await expect(ic.apply(desired)).rejects.toThrow(/nope/);
  });
});

describe('Lambda HTTP adapter', () => {
  const base = { rawPath: '/api/v1/me', requestContext: { requestId: 'r1', stage: '$default', http: { method: 'GET', path: '/api/v1/me' } } };
  it('parses Cognito group claim formats', () => {
    expect(parseGroups('[acp-cto acp-cfo]')).toEqual(['acp-cto', 'acp-cfo']);
    expect(parseGroups(['acp-cto'])).toEqual(['acp-cto']);
    expect(parseGroups('acp-cto')).toEqual(['acp-cto']);
    expect(parseGroups(undefined)).toEqual([]);
    expect(claimsFromAuthorizer({ sub: 's', username: 'u', token_use: 'access', exp: '1900000000', 'cognito:groups': '[a b]' })).toMatchObject({ username: 'u', exp: 1900000000, groups: ['a', 'b'] });
  });
  it('takes identity only from the authorizer context, never headers', () => {
    const forged = toHttpRequest({ ...base, headers: { 'x-acp-dev-user': 'admin', 'x-acp-agent-id': 'invoice-review', 'x-amzn-oidc-identity': 'admin' } });
    expect(forged.claims).toBeUndefined();
    expect(forged.workload).toBeUndefined();
    const iam = toHttpRequest({ ...base, rawPath: '/agent/v1/runs', requestContext: { ...base.requestContext, authorizer: { iam: { userArn: 'arn:aws:sts::111111111111:assumed-role/acp-acp-x-prod/session-1', userId: 'AROAEXAMPLEID1:session-1', accountId: '111111111111' } } } });
    expect(iam.workload).toMatchObject({ roleName: 'acp-acp-x-prod', roleId: 'AROAEXAMPLEID1', accountId: '111111111111' });
    const user = toHttpRequest({ ...base, requestContext: { ...base.requestContext, authorizer: { iam: { userArn: 'arn:aws:iam::111111111111:user/alice' } } } });
    expect(user.workload).toBeUndefined();
  });
  it('decodes base64 bodies and strips named stages', () => {
    const r = toHttpRequest({ ...base, rawPath: '/v1stage/api/v1/me', body: Buffer.from('{"a":1}').toString('base64'), isBase64Encoded: true, requestContext: { ...base.requestContext, stage: 'v1stage' } });
    expect(r.path).toBe('/api/v1/me');
    expect(r.rawBody).toBe('{"a":1}');
  });
  it('derives installation info from the function ARN', () => {
    expect(parseFunctionArn('arn:aws-us-gov:lambda:us-gov-west-1:123456789012:function:f')).toEqual({ partition: 'aws-us-gov', region: 'us-gov-west-1', accountId: '123456789012' });
    const i = installationFromEnv({ ACP_INSTALLATION_NAME: 'acp', ACP_TABLE_PREFIX: 'acp-acp-' }, 'arn:aws:lambda:eu-west-1:123456789012:function:f');
    expect(i).toMatchObject({ accountId: '123456789012', region: 'eu-west-1', local: false, secretPrefix: 'acp/acp/' });
    expect(() => installationFromEnv({})).toThrow(/ACP_INSTALLATION_NAME/);
  });
});
