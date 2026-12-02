// SPDX-License-Identifier: Apache-2.0
import { expect } from 'vitest';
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

export const prompt = 'Review invoice inv-1001 and summarise exceptions as JSON.';
