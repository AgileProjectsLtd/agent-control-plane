// SPDX-License-Identifier: Apache-2.0
// LOCAL measurement of storage operations for the interactive demo (input to the cost model).
// Uses the in-memory store's operation counter; one in-memory operation ≈ one DynamoDB request
// (transactions count once here but bill per item in DynamoDB — see the report notes).
// Usage: npx tsx services/demo-api/scripts/measure-ops.ts [ticks] [speed]
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryBlobStore, InMemoryTableStore, silentLogger } from '@acp/core';
import { createDemoApp, loadDemoContent } from '@acp/demo';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
const ticks = Number(process.argv[2] ?? 60);
const speed = Number(process.argv[3] ?? 5);

async function main() {
  const store = new InMemoryTableStore();
  let t = Date.parse('2026-12-02T10:00:00Z');
  const app = createDemoApp({ store, blobs: new InMemoryBlobStore(), log: silentLogger, content: loadDemoContent(join(root, 'config', 'demo')), release: { version: 'measure', sourceCommit: null }, allowedOrigins: [], secureCookies: false, now: () => new Date(t) });
  let cookie = '';
  let csrf = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.handle({ method, path, query: {}, headers: { cookie, 'x-acp-csrf': csrf }, rawBody: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of r.cookies) cookie = c.split(';')[0]!;
    const parsed = JSON.parse(r.body);
    if (parsed?.data?.csrfToken) csrf = parsed.data.csrfToken;
    return { status: r.status, body: parsed };
  };
  const baseline = await app.baseline();
  const items = Object.values(baseline.items).reduce((a, l) => a + (l?.length ?? 0), 0);
  let before = store.operationCount;
  const started = Date.now();
  await call('POST', '/demo/v1/session');
  const sessionOps = store.operationCount - before;
  const sessionMs = Date.now() - started;
  await call('POST', '/demo/v1/simulation/control', { action: 'speed', speed });
  const perTick: number[] = [];
  const msPerTick: number[] = [];
  let events = 0;
  for (let i = 0; i < ticks; i++) {
    t += 10_000;
    before = store.operationCount;
    const s = Date.now();
    const r = await call('POST', '/demo/v1/simulation/tick');
    msPerTick.push(Date.now() - s);
    perTick.push(store.operationCount - before);
    events += r.body.data?.newEvents ?? 0;
  }
  before = store.operationCount;
  await call('GET', '/api/v1/dashboards/ceo');
  const dashboardOps = store.operationCount - before;
  const sorted = [...perTick].sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
  console.log(JSON.stringify({
    environment: `local in-memory store, Node ${process.version}; NOT an AWS measurement`,
    baselineItemsCopiedPerWorkspace: items,
    baselineBlobsCopiedPerWorkspace: baseline.blobs.length,
    sessionCreate: { storeOps: sessionOps, wallMs: sessionMs },
    ticks: { count: ticks, speed, realSecondsPerTick: 10, events, opsMean: Math.round(perTick.reduce((a, b) => a + b, 0) / ticks), opsP50: pct(0.5), opsP95: pct(0.95), opsMax: sorted[sorted.length - 1], wallMsP95: [...msPerTick].sort((a, b) => a - b)[Math.ceil(ticks * 0.95) - 1] },
    dashboardCeoOps: dashboardOps,
  }, null, 2));
}
void main();
