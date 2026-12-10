// SPDX-License-Identifier: Apache-2.0
// Job handler wiring. Contexts are built from a test environment; no SDK client is called.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LAMBDA_ENV } from '@acp/contracts';
import type { AppContext } from '@acp/core';
import { CognitoDirectory, createJobHandler, DynamoDbTableStore } from '../src/index';

const KEYS = [LAMBDA_ENV.installationName, LAMBDA_ENV.tablePrefix, LAMBDA_ENV.configBucket, LAMBDA_ENV.userPoolId, LAMBDA_ENV.adminEmail];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('createJobHandler', () => {
  it('builds a fresh AWS context from process.env for every invocation and passes the event and env', async () => {
    Object.assign(process.env, { [LAMBDA_ENV.installationName]: 'acp', [LAMBDA_ENV.tablePrefix]: 'acp-acp-', [LAMBDA_ENV.configBucket]: 'cfg', [LAMBDA_ENV.userPoolId]: 'eu-west-1_abc', [LAMBDA_ENV.adminEmail]: 'admin@example.org' });
    const seen: Array<{ ctx: AppContext; event: unknown; env: unknown }> = [];
    const handler = createJobHandler({ directory: true }, async (ctx, event: { n: number }, env) => {
      seen.push({ ctx, event, env });
      return event.n * 2;
    });
    expect(await handler({ n: 21 }, { invokedFunctionArn: 'arn:aws:lambda:eu-central-1:123456789012:function:acp-acp-job' })).toBe(42);
    expect(await handler({ n: 1 })).toBe(2);
    expect(seen[0]!.event).toEqual({ n: 21 });
    expect(seen[0]!.env).toBe(process.env);
    expect(seen[0]!.ctx.store).toBeInstanceOf(DynamoDbTableStore);
    expect(seen[0]!.ctx.directory).toBeInstanceOf(CognitoDirectory);
    expect(seen[0]!.ctx.installation).toMatchObject({ region: 'eu-central-1', accountId: '123456789012' });
    expect(seen[1]!.ctx).not.toBe(seen[0]!.ctx);
    expect(seen[1]!.ctx.installation.accountId).toBe(process.env.ACP_ACCOUNT_ID ?? '000000000000');
  });

  it('surfaces configuration errors before running the job', async () => {
    delete process.env[LAMBDA_ENV.installationName];
    const job = vi.fn();
    await expect(createJobHandler({}, job)(undefined)).rejects.toThrow(`missing environment variable ${LAMBDA_ENV.installationName}`);
    expect(job).not.toHaveBeenCalled();
  });

  it('propagates job failures unchanged', async () => {
    Object.assign(process.env, { [LAMBDA_ENV.installationName]: 'acp', [LAMBDA_ENV.tablePrefix]: 'acp-acp-', [LAMBDA_ENV.configBucket]: 'cfg', [LAMBDA_ENV.adminEmail]: 'admin@example.org' });
    const boom = new Error('job failed');
    await expect(createJobHandler({}, async () => Promise.reject(boom))(undefined)).rejects.toBe(boom);
  });
});
