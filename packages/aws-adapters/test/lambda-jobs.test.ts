// SPDX-License-Identifier: Apache-2.0
// Job and SQS batch handler wiring. Contexts are built from a test environment; no SDK client is called.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LAMBDA_ENV } from '@acp/contracts';
import { createLocalContext, type AppContext } from '@acp/core';
import { createJobHandler, createSqsBatchHandler, DynamoDbTableStore, SqsQueuePublisher, type SqsRecord } from '../src/index';

const KEYS = [LAMBDA_ENV.installationName, LAMBDA_ENV.tablePrefix, LAMBDA_ENV.configBucket, LAMBDA_ENV.approvalsQueueUrl];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('createJobHandler', () => {
  it('builds a fresh AWS context from process.env for every invocation and passes the event and env', async () => {
    Object.assign(process.env, { [LAMBDA_ENV.installationName]: 'acp', [LAMBDA_ENV.tablePrefix]: 'acp-acp-', [LAMBDA_ENV.configBucket]: 'cfg', [LAMBDA_ENV.approvalsQueueUrl]: 'https://sqs.example/q' });
    const seen: Array<{ ctx: AppContext; event: unknown; env: unknown }> = [];
    const handler = createJobHandler({ queues: ['approvals'] }, async (ctx, event: { n: number }, env) => {
      seen.push({ ctx, event, env });
      return event.n * 2;
    });
    expect(await handler({ n: 21 }, { invokedFunctionArn: 'arn:aws:lambda:eu-central-1:123456789012:function:acp-acp-job' })).toBe(42);
    expect(await handler({ n: 1 })).toBe(2);
    expect(seen[0]!.event).toEqual({ n: 21 });
    expect(seen[0]!.env).toBe(process.env);
    expect(seen[0]!.ctx.store).toBeInstanceOf(DynamoDbTableStore);
    expect(seen[0]!.ctx.queue).toBeInstanceOf(SqsQueuePublisher);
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
});

describe('createSqsBatchHandler', () => {
  const rec = (messageId: string, body = '{}'): SqsRecord => ({ messageId, body });

  it('builds the context once per container from the first invocation ARN', async () => {
    const ctx = createLocalContext();
    const build = vi.fn(() => ctx);
    const handled: string[] = [];
    const handler = createSqsBatchHandler(build, async (c, r) => {
      expect(c).toBe(ctx);
      handled.push(r.messageId);
    });
    expect(await handler({ Records: [rec('a'), rec('b')] }, { invokedFunctionArn: 'arn:1' })).toEqual({ batchItemFailures: [] });
    expect(await handler({ Records: [rec('c')] }, { invokedFunctionArn: 'arn:2' })).toEqual({ batchItemFailures: [] });
    expect(await handler({})).toEqual({ batchItemFailures: [] });
    expect(await handler(undefined as never)).toEqual({ batchItemFailures: [] });
    expect(build).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledWith('arn:1');
    expect(handled).toEqual(['a', 'b', 'c']);
  });

  it('reports only failed records and logs the error class, never the body or message', async () => {
    const ctx = createLocalContext();
    const error = vi.spyOn(ctx.log, 'error');
    const handler = createSqsBatchHandler(
      () => ctx,
      async (_c, r) => {
        if (r.messageId === 'type') throw new TypeError('secret detail in message');
        if (r.messageId === 'string') throw 'a thrown string with secret';
      },
    );
    const res = await handler({ Records: [rec('ok-1'), rec('type', 'secret body'), rec('ok-2'), rec('string')] });
    expect(res).toEqual({ batchItemFailures: [{ itemIdentifier: 'type' }, { itemIdentifier: 'string' }] });
    expect(error.mock.calls).toEqual([
      ['sqs record failed', { messageId: 'type', error: 'TypeError' }],
      ['sqs record failed', { messageId: 'string', error: 'unknown' }],
    ]);
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret');
  });

  it('propagates context build failures (whole batch is retried) and retries the build next time', async () => {
    const ctx = createLocalContext();
    const build = vi.fn<(arn?: string) => AppContext>().mockImplementationOnce(() => {
      throw new Error('missing environment variable ACP_TABLE_PREFIX');
    }).mockReturnValue(ctx);
    const handler = createSqsBatchHandler(build, async () => {});
    await expect(handler({ Records: [rec('a')] })).rejects.toThrow(/ACP_TABLE_PREFIX/);
    expect(await handler({ Records: [rec('a')] })).toEqual({ batchItemFailures: [] });
    expect(build).toHaveBeenCalledTimes(2);
  });
});
