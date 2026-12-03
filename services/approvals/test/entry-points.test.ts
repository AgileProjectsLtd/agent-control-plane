// SPDX-License-Identifier: Apache-2.0
// Lambda entry points of the approvals service, run against the local in-memory context (no AWS calls).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@acp/core';
import { createHarness } from '../../../scripts/local/harness';

const local = vi.hoisted(() => ({ ctx: undefined as AppContext | undefined }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => {
    if (!local.ctx) throw new Error('test context not set');
    return local.ctx;
  }),
}));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { handler as httpHandler } from '../src/index';
import { handler as maintenanceHandler } from '../src/maintenance';

const ARN = 'arn:aws:lambda:eu-west-1:123456789012:function:acp-acp-approvals';
const event = (method: string, path: string, claims?: Record<string, unknown>) => ({
  rawPath: path,
  headers: {},
  requestContext: { requestId: 'req-1', stage: '$default', http: { method, path }, authorizer: claims ? { jwt: { claims } } : undefined },
});
const approver = { sub: 'approver', username: 'approver', token_use: 'access', 'cognito:groups': '[acp-approvers]' };

afterEach(() => vi.mocked(createAwsContext).mockClear());

describe('approvals HTTP entry point', () => {
  it('builds the context once with the approvals queue and serves only approvals routes', async () => {
    local.ctx = (await createHarness({ queue: true })).ctx;
    const inbox = await httpHandler(event('GET', '/api/v1/approvals', approver), { invokedFunctionArn: ARN });
    expect(inbox.statusCode).toBe(200);
    expect(JSON.parse(inbox.body!).data).toBeDefined();
    expect(createAwsContext).toHaveBeenCalledTimes(1);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { queues: ['approvals'] }, ARN);
    // Routes owned by another service are not served here; the cached context is reused.
    expect((await httpHandler(event('GET', '/api/v1/me', approver), { invokedFunctionArn: ARN })).statusCode).toBe(404);
    expect((await httpHandler(event('GET', '/api/v1/approvals'))).statusCode).toBe(401);
    expect(createAwsContext).toHaveBeenCalledTimes(1);
  });
});

describe('approval maintenance job', () => {
  it('runs maintenance with the approvals queue publisher and the invoked function ARN', async () => {
    local.ctx = (await createHarness({ queue: true })).ctx;
    const info = vi.spyOn(local.ctx.log, 'info');
    const result = await maintenanceHandler(undefined, { invokedFunctionArn: ARN });
    expect(result).toEqual({ expired: 0, republished: 0, markedUnknown: 0 });
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { queues: ['approvals'] }, ARN);
    expect(info).toHaveBeenCalledWith('approval maintenance', result);
    // Without a Lambda context object the ARN is simply absent.
    await maintenanceHandler(undefined);
    expect(vi.mocked(createAwsContext).mock.calls.at(-1)![2]).toBeUndefined();
  });
});
