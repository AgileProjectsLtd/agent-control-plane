// SPDX-License-Identifier: Apache-2.0
// Reporting API entry point against the local in-memory context (createAwsContext replaced; no AWS calls).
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

const ARN = 'arn:aws:lambda:us-east-1:111111111111:function:acp-acp-reporting-api';
const get = (path: string, claims?: Record<string, unknown>) => ({ rawPath: path, requestContext: { requestId: 'r', http: { method: 'GET', path }, authorizer: claims ? { jwt: { claims } } : undefined } });

describe('reporting-api entry point', () => {
  it('builds a context without optional adapters and serves only reporting routes', async () => {
    local.ctx = (await createHarness()).ctx;
    const ceo = { sub: 'ceo', username: 'ceo', token_use: 'access', 'cognito:groups': ['acp-ceo'] };
    const res = await handler(get('/api/v1/dashboards/ceo', ceo), { invokedFunctionArn: ARN });
    expect(res.statusCode).toBe(200);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, {}, ARN);
    expect((await handler(get('/api/v1/dashboards/ceo'))).statusCode).toBe(401);
    // Register routes belong to the control API function.
    expect((await handler(get('/api/v1/agents', ceo))).statusCode).toBe(404);
    expect(createAwsContext).toHaveBeenCalledTimes(1);
  });
});
