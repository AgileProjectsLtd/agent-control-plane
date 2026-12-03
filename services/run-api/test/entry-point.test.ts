// SPDX-License-Identifier: Apache-2.0
// Run API entry point against the local in-memory context (createAwsContext replaced; no AWS calls).
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@acp/core';
import { createHarness } from '../../../scripts/local/harness';

const local = vi.hoisted(() => ({ ctx: undefined as AppContext | undefined }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => local.ctx!),
}));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { handler } from '../src/index';

const ARN = 'arn:aws:lambda:us-east-1:111111111111:function:acp-acp-run-api';
const ev = (method: string, path: string, iam?: Record<string, string>) => ({ rawPath: path, body: '{}', requestContext: { requestId: 'r', http: { method, path }, authorizer: iam ? { iam } : undefined } });

describe('run-api entry point', () => {
  it('builds a context with the telemetry queue and requires a workload identity', async () => {
    local.ctx = (await createHarness()).ctx;
    expect((await handler(ev('POST', '/agent/v1/runs'), { invokedFunctionArn: ARN })).statusCode).toBe(401);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { queues: ['telemetry'] }, ARN);
    // A human IAM user is never a workload principal.
    expect((await handler(ev('POST', '/agent/v1/runs', { userArn: 'arn:aws:iam::111111111111:user/alice' }))).statusCode).toBe(401);
    // Model permits are served by their own function.
    expect((await handler(ev('POST', '/agent/v1/runs/run_00000000000000000000000000/model-permits'))).statusCode).toBe(404);
    expect(createAwsContext).toHaveBeenCalledTimes(1);
  });
});
