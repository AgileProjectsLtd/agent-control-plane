// SPDX-License-Identifier: Apache-2.0
// Helpers shared by integration tests and the labelled local demo: an Agent Card built from the
// default template, and a register entry taken from draft to active through the HTTP API.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS_DIR, type Harness } from './harness';

export function agentCardMarkdown(overrides: Record<string, string> = {}): string {
  let md = readFileSync(join(DEFAULTS_DIR, 'agent-card-template.md'), 'utf8');
  md = md.replace('REPLACE_WITH_BUSINESS_OWNER_USER_ID', overrides.businessOwner ?? 'owner').replace('REPLACE_WITH_TECHNICAL_OWNER_USER_ID', overrides.technicalOwner ?? 'techowner');
  if (overrides.id) md = md.replace('id: invoice-review', `id: ${overrides.id}`);
  if (overrides.name) md = md.replace('name: Invoice Review Agent', `name: ${overrides.name}`);
  if (overrides.businessUnitId) md = md.replace('businessUnitId: finance', `businessUnitId: ${overrides.businessUnitId}`);
  return md;
}

export function expectStatus<T>(r: { status: number; body: T; text: string }, status: number | number[], label: string): T {
  const ok = Array.isArray(status) ? status.includes(r.status) : r.status === status;
  if (!ok) throw new Error(`${label}: expected ${String(status)} got ${r.status}: ${r.text.slice(0, 600)}`);
  return r.body;
}

/** Registers an entry as its owner and marks it as in use. Returns the agent id. */
export async function registerActiveAgent(h: Harness, opts: { agentId?: string; businessUnitId?: string; name?: string } = {}): Promise<string> {
  const agentId = opts.agentId ?? 'invoice-review';
  const owner = h.as('owner');
  expectStatus(await owner.post('/api/v1/agents', { markdown: agentCardMarkdown({ id: agentId, businessUnitId: opts.businessUnitId ?? 'finance', ...(opts.name ? { name: opts.name } : {}) }) }), 201, 'register agent');
  expectStatus(await owner.post(`/api/v1/agents/${agentId}/activate`), 200, 'activate agent');
  return agentId;
}
