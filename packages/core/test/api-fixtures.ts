// SPDX-License-Identifier: Apache-2.0
// Shared setup for HTTP route-handler tests. Everything runs in-process against the in-memory
// store: nothing here is AWS evidence.
import { expect } from 'vitest';
import type { importService } from '@acp/core';
import { createHarness, type Harness } from '../../../scripts/local/harness';
import { agentCardMarkdown, registerActiveAgent } from '../../../scripts/local/scenario';

export { agentCardMarkdown, createHarness, registerActiveAgent, type Harness };

type DailySummaryImport = importService.DailySummaryImport;

/** Uploads and activates a configuration document through the API. */
export async function activateDoc(h: Harness, docId: string, markdown: string, user = 'admin') {
  const api = h.as(user);
  const up = await api.post(`/api/v1/config/${docId}/revisions`, { markdown });
  expect(up.status, up.text).toBe(201);
  const cfg = await api.get('/api/v1/config');
  const act = await api.post(`/api/v1/config/${docId}/activate`, { revision: up.body.data.meta.revision, expectedManifestRevision: cfg.body.meta.manifest.revision });
  expect(act.status, act.text).toBe(200);
  return act.body.data;
}

export async function activeMarkdown(h: Harness, docId: string): Promise<string> {
  const r = await h.as('admin').get(`/api/v1/config/${docId}`);
  expect(r.status, r.text).toBe(200);
  return r.body.data.markdown as string;
}

/**
 * Adds business-unit-scoped and narrow users:
 * - `ops-cto`: CTO role limited to the operations unit
 * - `ops-cfo`: CFO role limited to the operations unit
 * - `nobody`: authenticated user whose group maps to no role
 */
export async function addScopedUsers(h: Harness): Promise<void> {
  const roles = (await activeMarkdown(h, 'roles')).replace(
    'groupBindings:\n',
    ['groupBindings:', '  - group: acp-ops-cto', '    roles: [cto]', '    businessUnits: [operations]', '  - group: acp-ops-cfo', '    roles: [cfo]', '    businessUnits: [operations]', ''].join('\n'),
  );
  await activateDoc(h, 'roles', roles);
  h.ctx.directory.add('ops-cto', 'ops-cto@example.org', ['acp-ops-cto']);
  h.ctx.directory.add('ops-cfo', 'ops-cfo@example.org', ['acp-ops-cfo']);
  h.ctx.directory.add('nobody', 'nobody@example.org', ['acp-unmapped']);
}

/** One day of recorded activity for an agent, with overridable parts. */
export const summary = (agentId: string, day: string, extra: Partial<DailySummaryImport> = {}): DailySummaryImport => ({
  agentId,
  businessUnitId: 'finance',
  stage: 'production',
  day,
  source: 'external-import',
  runs: { started: 10, succeeded: 8, failed: 1, cancelled: 1, withIntervention: 2 },
  functional: { evaluated: 8, passed: 6 },
  business: { verified: 8, success: 4 },
  usage: { modelCalls: 20, inputTokens: 1000, outputTokens: 400, costMicroUsd: 250_000, modelRef: 'demo-model' },
  ...extra,
});

/** A valid benefit claim body. */
export const benefitBody = (attributionRef: string, extra: Record<string, unknown> = {}) => ({
  type: 'avoided_cost',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  quantity: 10,
  unit: 'invoices',
  unitValueMicroUsd: 2_000_000,
  evidence: 'Ticket sample reviewed by finance.',
  assumptions: 'Each invoice saves two dollars of clerk time.',
  attributionRef,
  ...extra,
});
