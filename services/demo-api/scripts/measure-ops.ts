// SPDX-License-Identifier: Apache-2.0
// LOCAL measurement of storage operations for the interactive demo (input to the cost model).
// Uses the in-memory store's operation counter; one in-memory operation ≈ one DynamoDB request
// (transactions count once here but bill per item in DynamoDB).
// Usage: npx tsx services/demo-api/scripts/measure-ops.ts
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryBlobStore, InMemoryTableStore, silentLogger } from '@acp/core';
import { createDemoApp, loadDemoContent } from '@acp/demo';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');

async function main() {
  const store = new InMemoryTableStore();
  const app = createDemoApp({ store, blobs: new InMemoryBlobStore(), log: silentLogger, content: loadDemoContent(join(root, 'config', 'demo')), release: { version: 'measure', sourceCommit: null }, allowedOrigins: [], secureCookies: false });
  let cookie = '';
  const call = async (method: string, path: string) => {
    const r = await app.handle({ method, path, query: {}, headers: { cookie } });
    for (const c of r.cookies) cookie = c.split(';')[0]!;
    return r.status;
  };
  const baseline = await app.baseline();
  const items = Object.values(baseline.items).reduce((a, l) => a + (l?.length ?? 0), 0);
  const measure = async (method: string, path: string) => {
    const before = store.operationCount;
    const started = Date.now();
    const status = await call(method, path);
    return { status, storeOps: store.operationCount - before, wallMs: Date.now() - started };
  };
  console.log(JSON.stringify({
    environment: `local in-memory store, Node ${process.version}; NOT an AWS measurement`,
    itemsCopiedPerVisitor: items,
    documentsCopiedPerVisitor: baseline.blobs.length,
    sessionCreate: await measure('POST', '/demo/v1/session'),
    me: await measure('GET', '/api/v1/me'),
    registerList: await measure('GET', '/api/v1/use-cases'),
    dashboardCeo: await measure('GET', '/api/v1/dashboards/ceo'),
  }, null, 2));
}
void main();
