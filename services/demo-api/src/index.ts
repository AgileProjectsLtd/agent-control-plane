// SPDX-License-Identifier: Apache-2.0
// Demo Lambda entry point. Built only into the opt-in demo stack (infra/cdk demo app).
import { readFileSync } from 'node:fs';
import { DynamoDbTableStore, S3BlobStore } from '@acp/aws-adapters';
import { consoleLogger } from '@acp/core';
import { createDemoApp, type DemoApp, type DemoContent } from '@acp/demo';
import { cachedFlag, createHandler } from './handler';

export const DEMO_ENV = {
  tablePrefix: 'ACP_TABLE_PREFIX',
  bucket: 'ACP_DEMO_BUCKET',
  allowedOrigins: 'ACP_DEMO_ALLOWED_ORIGINS',
  disabled: 'ACP_DEMO_DISABLED',
  limits: 'ACP_DEMO_LIMITS',
  version: 'ACP_VERSION',
  sourceCommit: 'ACP_SOURCE_COMMIT',
  cookiePath: 'ACP_DEMO_COOKIE_PATH',
} as const;

let app: DemoApp | undefined;

function build(): DemoApp {
  const env = process.env;
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`missing environment variable ${k}`);
    return v;
  };
  const content = JSON.parse(readFileSync(new URL('./demo-content.json', import.meta.url), 'utf8')) as DemoContent;
  const store = new DynamoDbTableStore({ tablePrefix: need(DEMO_ENV.tablePrefix) });
  // Operator kill switch: env override, or the DEMOCONTROL item ({disabled: true}) in the demo's own table.
  const killSwitch = cachedFlag(async () => env[DEMO_ENV.disabled] === 'true' || (await store.get('registry', 'DEMOCONTROL', 'META'))?.disabled === true, 30_000);
  return createDemoApp({
    store,
    blobs: new S3BlobStore(need(DEMO_ENV.bucket)),
    log: consoleLogger,
    content,
    release: { version: env[DEMO_ENV.version] ?? '0.0.0', sourceCommit: env[DEMO_ENV.sourceCommit] ?? null },
    allowedOrigins: (env[DEMO_ENV.allowedOrigins] ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    secureCookies: true,
    cookiePath: env[DEMO_ENV.cookiePath] || '/',
    killSwitch,
    limits: env[DEMO_ENV.limits] ? (JSON.parse(env[DEMO_ENV.limits]!) as Record<string, number>) : undefined,
  });
}

export const handler = createHandler(() => (app ??= build()));
