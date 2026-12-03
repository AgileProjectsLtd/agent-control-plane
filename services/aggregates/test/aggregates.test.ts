// SPDX-License-Identifier: Apache-2.0
// Scheduled aggregation entry point, run against the local in-memory context (no AWS calls).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@acp/core';
import { createHarness } from '../../../scripts/local/harness';

const local = vi.hoisted(() => ({ ctx: undefined as AppContext | undefined }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => local.ctx!),
}));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { handler } from '../src/index';

const ARN = 'arn:aws:lambda:us-east-1:123456789012:function:acp-acp-aggregates';

beforeEach(async () => {
  local.ctx = (await createHarness()).ctx;
  vi.mocked(createAwsContext).mockClear();
});

describe('aggregates job', () => {
  it('defaults to the last two days and builds a context without optional adapters', async () => {
    const info = vi.spyOn(local.ctx!.log, 'info');
    const r = await handler(undefined, { invokedFunctionArn: ARN });
    expect(r.days).toHaveLength(2);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, {}, ARN);
    expect(info).toHaveBeenCalledWith('aggregation', r);
  });

  it('accepts 1 to 31 days and clamps anything else to the default', async () => {
    expect((await handler({ days: 1 })).days).toHaveLength(1);
    expect((await handler({ days: 31 })).days).toHaveLength(31);
    for (const days of [0, -3, 32, 2.5, Number.NaN, '5' as unknown as number]) {
      expect((await handler({ days })).days).toHaveLength(2);
    }
    expect((await handler({})).days).toHaveLength(2);
  });
});
