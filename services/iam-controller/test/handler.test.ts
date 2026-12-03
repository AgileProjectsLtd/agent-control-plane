// SPDX-License-Identifier: Apache-2.0
// iam-controller entry point. AwsIamController is replaced by a recording fake: no IAM calls are made.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IamController } from '@acp/core';

const fake = vi.hoisted(() => ({ configs: [] as unknown[], observed: [] as unknown[] }));
vi.mock('../../../packages/aws-adapters/src/iam', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/iam')>()),
  AwsIamController: class {
    readonly simulated = false;
    constructor(cfg: unknown) {
      fake.configs.push(cfg);
    }
    async apply() {
      return { exists: true };
    }
    async observe(roleName: string, path?: string) {
      fake.observed.push({ roleName, path });
      return { exists: false };
    }
  },
}));

import { IamRequestRejected } from '@acp/aws-adapters';
import { LAMBDA_ENV } from '@acp/contracts';
import { createControllerHandler, handler } from '../src/index';

const ARN = 'arn:aws-us-gov:lambda:us-gov-west-1:123456789012:function:acp-acp-iam-controller';
const BOUNDARY = 'arn:aws-us-gov:iam::123456789012:policy/acp-acp-workload-boundary';
const saved = { boundary: process.env[LAMBDA_ENV.boundaryPolicyArn], name: process.env[LAMBDA_ENV.installationName] };
const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));

beforeEach(() => {
  fake.configs.length = 0;
  fake.observed.length = 0;
  process.env[LAMBDA_ENV.boundaryPolicyArn] = BOUNDARY;
  process.env[LAMBDA_ENV.installationName] = 'acp';
});
afterEach(() => {
  restore(LAMBDA_ENV.boundaryPolicyArn, saved.boundary);
  restore(LAMBDA_ENV.installationName, saved.name);
});

describe('iam-controller Lambda handler', () => {
  it('derives partition and account from the invoked function ARN', async () => {
    expect(await handler({ op: 'observe', roleName: 'acp-acp-x-prod', path: '/acp/acp/' }, { invokedFunctionArn: ARN })).toEqual({ ok: true, observed: { exists: false } });
    expect(fake.configs).toEqual([{ installationName: 'acp', partition: 'aws-us-gov', accountId: '123456789012', boundaryPolicyArn: BOUNDARY }]);
    expect(fake.observed).toEqual([{ roleName: 'acp-acp-x-prod', path: '/acp/acp/' }]);
  });

  it('refuses to run when the ARN or environment is misconfigured', async () => {
    const req = { op: 'observe' as const, roleName: 'r' };
    await expect(handler(req)).rejects.toThrow('iam-controller misconfigured');
    await expect(handler(req, {})).rejects.toThrow('iam-controller misconfigured');
    await expect(handler(req, { invokedFunctionArn: 'arn:aws:lambda:us-east-1:12345:function:f' })).rejects.toThrow('iam-controller misconfigured');
    await expect(handler(req, { invokedFunctionArn: 'arn:aws:iam::123456789012:role/f' })).rejects.toThrow('iam-controller misconfigured');
    delete process.env[LAMBDA_ENV.boundaryPolicyArn];
    await expect(handler(req, { invokedFunctionArn: ARN })).rejects.toThrow('iam-controller misconfigured');
    process.env[LAMBDA_ENV.boundaryPolicyArn] = BOUNDARY;
    process.env[LAMBDA_ENV.installationName] = '';
    await expect(handler(req, { invokedFunctionArn: ARN })).rejects.toThrow('iam-controller misconfigured');
    expect(fake.configs).toEqual([]);
  });
});

describe('createControllerHandler', () => {
  const controller = (overrides: Partial<IamController> = {}): IamController => ({
    simulated: true,
    apply: vi.fn(async () => ({ exists: true }) as never),
    observe: vi.fn(async () => ({ exists: false }) as never),
    ...overrides,
  });

  it('applies object desired states only and passes the function ARN to the builder', async () => {
    const c = controller();
    const build = vi.fn(() => c);
    const h = createControllerHandler(build);
    const desired = { roleName: 'acp-acp-x-prod' } as never;
    expect(await h({ op: 'apply', desired }, { invokedFunctionArn: ARN })).toEqual({ ok: true, observed: { exists: true } });
    expect(build).toHaveBeenCalledWith(ARN);
    expect(c.apply).toHaveBeenCalledWith(desired);
    expect(await h({ op: 'apply', desired: 'x' as never })).toEqual({ ok: false, error: 'invalid request' });
    expect(await h({ op: 'apply' } as never)).toEqual({ ok: false, error: 'invalid request' });
    expect(await h(undefined as never)).toEqual({ ok: false, error: 'invalid request' });
    expect(await h({ op: 'observe', roleName: 'x'.repeat(65) })).toEqual({ ok: false, error: 'invalid request' });
    expect(await h({ op: 'observe', roleName: 42 } as never)).toEqual({ ok: false, error: 'invalid request' });
    expect(c.apply).toHaveBeenCalledTimes(1);
    expect(c.observe).not.toHaveBeenCalled();
  });

  it('returns validation rejections as errors and rethrows anything else', async () => {
    const rejecting = createControllerHandler(() => controller({ apply: async () => { throw new IamRequestRejected('role path outside the ACP workload path'); } }));
    expect(await rejecting({ op: 'apply', desired: {} as never })).toEqual({ ok: false, error: 'role path outside the ACP workload path' });
    const failing = createControllerHandler(() => controller({ observe: async () => { throw Object.assign(new Error('throttled'), { name: 'ThrottlingException' }); } }));
    await expect(failing({ op: 'observe', roleName: 'acp-acp-x-prod' })).rejects.toThrow('throttled');
  });
});
