// SPDX-License-Identifier: Apache-2.0
// Tool gateway entry points (HTTP and the approved-action SQS consumer) against the local in-memory
// context (createAwsContext replaced; no AWS calls).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@acp/core';
import { createHarness } from '../../../scripts/local/harness';

const local = vi.hoisted(() => ({ ctx: undefined as AppContext | undefined }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => local.ctx!),
}));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { handler as dispatchHandler } from '../src/dispatch';
import { handler as httpHandler } from '../src/index';

const ARN = 'arn:aws:lambda:us-east-1:111111111111:function:acp-acp-tool-gateway';

beforeAll(async () => {
  local.ctx = (await createHarness({ queue: true })).ctx;
});

describe('tool-gateway HTTP entry point', () => {
  it('builds a context with email and the approvals queue and requires a workload identity', async () => {
    vi.mocked(createAwsContext).mockClear();
    const path = '/agent/v1/runs/run_00000000000000000000000000/tools/send-email';
    const res = await httpHandler({ rawPath: path, body: '{}', requestContext: { requestId: 'r', http: { method: 'POST', path } } }, { invokedFunctionArn: ARN });
    expect(res.statusCode).toBe(401);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { email: true, queues: ['approvals'] }, ARN);
  });
});

describe('approved-action dispatcher', () => {
  it('builds its context once per container with email only', async () => {
    vi.mocked(createAwsContext).mockClear();
    expect(await dispatchHandler({ Records: [] }, { invokedFunctionArn: ARN })).toEqual({ batchItemFailures: [] });
    expect(await dispatchHandler(undefined as never)).toEqual({ batchItemFailures: [] });
    expect(createAwsContext).toHaveBeenCalledTimes(1);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { email: true }, ARN);
  });

  it('discards malformed messages with a warning, skips unknown approvals and redelivers unparseable bodies', async () => {
    const warn = vi.spyOn(local.ctx!.log, 'warn');
    const info = vi.spyOn(local.ctx!.log, 'info');
    const error = vi.spyOn(local.ctx!.log, 'error');
    const res = await dispatchHandler({
      Records: [
        { messageId: 'wrong-type', body: JSON.stringify({ type: 'telemetry.event', payload: { approvalId: 'apr_1' } }) },
        { messageId: 'no-id', body: JSON.stringify({ type: 'approval.dispatch', payload: {} }) },
        { messageId: 'numeric-id', body: JSON.stringify({ type: 'approval.dispatch', payload: { approvalId: 7 } }) },
        { messageId: 'unknown', body: JSON.stringify({ type: 'approval.dispatch', payload: { approvalId: 'apr_unknown' } }) },
        { messageId: 'garbage', body: '{not json' },
      ],
    });
    expect(res).toEqual({ batchItemFailures: [{ itemIdentifier: 'garbage' }] });
    expect(warn.mock.calls.map((c) => c[1])).toEqual([{ messageId: 'wrong-type' }, { messageId: 'no-id' }, { messageId: 'numeric-id' }]);
    expect(info).toHaveBeenCalledWith('approval dispatch', { approvalId: 'apr_unknown', result: 'skipped' });
    // Only the error class is logged, never the message body.
    expect(error).toHaveBeenCalledWith('sqs record failed', { messageId: 'garbage', error: 'SyntaxError' });
    expect(JSON.stringify(error.mock.calls)).not.toContain('not json');
  });
});

describe('dispatcher with JSON null bodies', () => {
  it('logs and discards a null JSON body instead of failing the record', async () => {
    const warn = vi.spyOn(local.ctx!.log, 'warn');
    expect(await dispatchHandler({ Records: [{ messageId: 'null', body: 'null' }] })).toEqual({ batchItemFailures: [] });
    expect(warn).toHaveBeenCalledWith('discarding malformed dispatch message', { messageId: 'null' });
  });
});
