// SPDX-License-Identifier: Apache-2.0
// Shared setup for HTTP route-handler tests. Everything runs in-process against the in-memory
// store and simulated adapters: nothing here is AWS evidence.
import { expect } from 'vitest';
import { createHarness, type Harness } from '../../../scripts/local/harness';
import { agentCardMarkdown, externalAgentRun, governedReleaseScenario } from '../../../scripts/local/scenario';

export { agentCardMarkdown, createHarness, externalAgentRun, governedReleaseScenario, type Harness };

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

/** Card for an additional agent (the shared permissions document belongs to invoice-review only). */
export function extraCard(id: string, overrides: Record<string, string> = {}): string {
  return agentCardMarkdown({ id, ...overrides }).replace('permissionsRef: invoice-review-permissions\n', '');
}

/**
 * Adds business-unit-scoped and narrow users:
 * - `ops-cto`: CTO role limited to the operations unit
 * - `ops-cfo`: CFO role limited to the operations unit
 * - `ops-approver`: approver limited to the operations unit
 * - `auditor`: compliance role only (no approver role), granted `runs.read` but not `agents.write`
 * - `nobody`: authenticated user whose group maps to no role
 */
export async function addScopedUsers(h: Harness): Promise<void> {
  const roles = (await activeMarkdown(h, 'roles'))
    .replace('permissions: [agents.read, agents.suspend, permissions.read, config.read', 'permissions: [agents.read, agents.suspend, permissions.read, runs.read, config.read')
    .replace(
      'groupBindings:\n',
      [
        'groupBindings:',
        '  - group: acp-ops-cto',
        '    roles: [cto]',
        '    businessUnits: [operations]',
        '  - group: acp-ops-cfo',
        '    roles: [cfo]',
        '    businessUnits: [operations]',
        '  - group: acp-ops-approvers',
        '    roles: [approver]',
        '    businessUnits: [operations]',
        '  - group: acp-auditors',
        '    roles: [compliance]',
        "    businessUnits: ['*']",
        '',
      ].join('\n'),
    );
  await activateDoc(h, 'roles', roles);
  h.ctx.directory.add('ops-cto', 'ops-cto@example.org', ['acp-ops-cto']);
  h.ctx.directory.add('ops-cfo', 'ops-cfo@example.org', ['acp-ops-cfo']);
  h.ctx.directory.add('ops-approver', 'ops-approver@example.org', ['acp-ops-approvers']);
  h.ctx.directory.add('auditor', 'auditor@example.org', ['acp-auditors']);
  h.ctx.directory.add('nobody', 'nobody@example.org', ['acp-unmapped']);
}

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
