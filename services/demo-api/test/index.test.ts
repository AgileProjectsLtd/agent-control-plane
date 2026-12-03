// SPDX-License-Identifier: Apache-2.0
// Demo Lambda entry point wiring. The DynamoDB/S3 adapters, the bundled demo content and the demo app
// itself are replaced with recording fakes: no AWS calls are made.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';

const fakes = vi.hoisted(() => ({
  apps: [] as Array<Record<string, any>>,
  stores: [] as Array<{ opts: unknown; get: ReturnType<typeof vi.fn> }>,
  buckets: [] as string[],
  storeGet: undefined as undefined | ((...args: unknown[]) => Promise<unknown>),
  contentReads: 0,
}));

vi.mock('../../../packages/aws-adapters/src/dynamodb-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/dynamodb-store')>()),
  DynamoDbTableStore: class {
    readonly get: ReturnType<typeof vi.fn>;
    constructor(opts: unknown) {
      this.get = vi.fn((...args: unknown[]) => (fakes.storeGet ? fakes.storeGet(...args) : Promise.resolve(undefined)));
      fakes.stores.push({ opts, get: this.get });
    }
  },
}));
vi.mock('../../../packages/aws-adapters/src/s3-blob-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/s3-blob-store')>()),
  S3BlobStore: class {
    constructor(bucket: string) {
      fakes.buckets.push(bucket);
    }
  },
}));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    readFileSync: ((path: unknown, ...rest: unknown[]) => {
      if (path instanceof URL && path.pathname.endsWith('/demo-api/src/demo-content.json')) {
        fakes.contentReads++;
        return JSON.stringify({ people: [{ id: 'p1' }] });
      }
      return (fs.readFileSync as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof fs.readFileSync,
  };
});
vi.mock('@acp/demo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@acp/demo')>()),
  createDemoApp: (opts: Record<string, any>) => {
    fakes.apps.push(opts);
    return { handle: async () => ({ status: 204, headers: { 'x-test': '1' }, cookies: [], body: '' }), baseline: async () => ({}) };
  },
}));

const KEYS = ['ACP_TABLE_PREFIX', 'ACP_DEMO_BUCKET', 'ACP_DEMO_ALLOWED_ORIGINS', 'ACP_DEMO_DISABLED', 'ACP_DEMO_LIMITS', 'ACP_VERSION', 'ACP_SOURCE_COMMIT', 'ACP_DEMO_COOKIE_PATH'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const event = { rawPath: '/demo/v1/session', headers: {}, requestContext: { requestId: 'r1', http: { method: 'GET' } } } as unknown as APIGatewayProxyEventV2;

async function freshHandler() {
  vi.resetModules();
  return (await import('../src/index')).handler;
}

beforeEach(() => {
  for (const k of KEYS) delete process.env[k];
  fakes.apps.length = 0;
  fakes.stores.length = 0;
  fakes.buckets.length = 0;
  fakes.storeGet = undefined;
  fakes.contentReads = 0;
});
afterEach(() => {
  vi.useRealTimers();
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('demo Lambda entry point', () => {
  it('names the env contract', async () => {
    const { DEMO_ENV } = await import('../src/index');
    expect(Object.values(DEMO_ENV).sort()).toEqual([...KEYS].sort());
  });

  it('fails while required variables are missing and builds once they are set', async () => {
    const handler = await freshHandler();
    await expect(handler(event)).rejects.toThrow('missing environment variable ACP_TABLE_PREFIX');
    process.env.ACP_TABLE_PREFIX = 'acp-demo-';
    await expect(handler(event)).rejects.toThrow('missing environment variable ACP_DEMO_BUCKET');
    expect(fakes.apps).toEqual([]);
    process.env.ACP_DEMO_BUCKET = 'acp-demo-bucket';
    expect(await handler(event)).toEqual({ statusCode: 204, headers: { 'x-test': '1' }, cookies: undefined, body: '' });
    await handler(event);
    expect(fakes.apps).toHaveLength(1); // built once, then cached
  });

  it('applies safe defaults for optional settings', async () => {
    process.env.ACP_TABLE_PREFIX = 'acp-demo-';
    process.env.ACP_DEMO_BUCKET = 'acp-demo-bucket';
    process.env.ACP_DEMO_COOKIE_PATH = '';
    await (await freshHandler())(event);
    const opts = fakes.apps[0]!;
    expect(fakes.stores[0]!.opts).toEqual({ tablePrefix: 'acp-demo-' });
    expect(fakes.buckets).toEqual(['acp-demo-bucket']);
    expect(fakes.contentReads).toBe(1);
    expect(opts.content).toEqual({ people: [{ id: 'p1' }] });
    expect(opts.release).toEqual({ version: '0.0.0', sourceCommit: null });
    expect(opts.allowedOrigins).toEqual([]); // fail closed: no browser mutations
    expect(opts.secureCookies).toBe(true);
    expect(opts.cookiePath).toBe('/');
    expect(opts.limits).toBeUndefined();
  });

  it('parses origins, release, cookie path and limits from the environment', async () => {
    Object.assign(process.env, {
      ACP_TABLE_PREFIX: 'acp-demo-',
      ACP_DEMO_BUCKET: 'b',
      ACP_DEMO_ALLOWED_ORIGINS: ' https://a.example.org ,,https://b.example.org ',
      ACP_VERSION: '1.2.3',
      ACP_SOURCE_COMMIT: 'abc1234',
      ACP_DEMO_COOKIE_PATH: '/demo',
      ACP_DEMO_LIMITS: '{"maxSessions":5}',
    });
    await (await freshHandler())(event);
    expect(fakes.apps[0]).toMatchObject({
      allowedOrigins: ['https://a.example.org', 'https://b.example.org'],
      release: { version: '1.2.3', sourceCommit: 'abc1234' },
      cookiePath: '/demo',
      limits: { maxSessions: 5 },
    });
  });

  it('kill switch reads the DEMOCONTROL item at most every 30 seconds and honours the env override', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    process.env.ACP_TABLE_PREFIX = 'acp-demo-';
    process.env.ACP_DEMO_BUCKET = 'b';
    await (await freshHandler())(event);
    const killSwitch = fakes.apps[0]!.killSwitch as () => Promise<boolean>;
    const get = fakes.stores[0]!.get;

    expect(await killSwitch()).toBe(false);
    expect(get).toHaveBeenCalledWith('registry', 'DEMOCONTROL', 'META');
    fakes.storeGet = async () => ({ disabled: true });
    expect(await killSwitch()).toBe(false); // cached
    vi.advanceTimersByTime(30_001);
    expect(await killSwitch()).toBe(true);
    expect(get).toHaveBeenCalledTimes(2);

    // A read failure keeps the last known value (fail safe).
    fakes.storeGet = async () => {
      throw new Error('unavailable');
    };
    vi.advanceTimersByTime(30_001);
    expect(await killSwitch()).toBe(true);

    // The environment override wins without reading the table; a non-true flag value does not disable.
    fakes.storeGet = async () => ({ disabled: 'yes' });
    vi.advanceTimersByTime(30_001);
    expect(await killSwitch()).toBe(false);
    process.env.ACP_DEMO_DISABLED = 'true';
    vi.advanceTimersByTime(30_001);
    const calls = get.mock.calls.length;
    expect(await killSwitch()).toBe(true);
    expect(get.mock.calls.length).toBe(calls);
  });
});
