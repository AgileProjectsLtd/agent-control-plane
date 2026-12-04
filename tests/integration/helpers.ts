// SPDX-License-Identifier: Apache-2.0
import { expect } from 'vitest';
import { importService } from '@acp/core';
import type { Harness } from '../../scripts/local/harness';

/** Uploads and activates a configuration document via the API (as admin by default). */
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

/** A recorded day of activity for an entry. Figures are small and easy to add up by hand. */
export const summary = (agentId: string, day: string, patch: Partial<importService.DailySummaryImport> = {}): importService.DailySummaryImport => ({
  agentId,
  businessUnitId: 'finance',
  stage: 'production',
  day,
  source: 'external-import',
  runs: { started: 10, succeeded: 8, failed: 2, cancelled: 0, withIntervention: 1 },
  functional: { evaluated: 8, passed: 6 },
  business: { verified: 8, success: 4 },
  usage: { modelCalls: 20, inputTokens: 2000, outputTokens: 500, costMicroUsd: 1_500_000, modelRef: 'demo-model' },
  ...patch,
});

export const daysAgo = (n: number, from = new Date()): string => new Date(from.getTime() - n * 86400_000).toISOString().slice(0, 10);
