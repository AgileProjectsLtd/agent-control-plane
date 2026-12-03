// SPDX-License-Identifier: Apache-2.0
// The default credential chain is replaced with a fake so no IMDS/network lookup happens.
import { describe, expect, it, vi } from 'vitest';
import { AgentControlPlaneClient } from '../src/index';
import { fakeFetch } from './fake-fetch';

const providerCalls = vi.hoisted(() => ({ created: 0, resolved: 0 }));
vi.mock('@aws-sdk/credential-provider-node', () => ({
  defaultProvider: () => {
    providerCalls.created++;
    return async () => {
      providerCalls.resolved++;
      return { accessKeyId: 'AKIDDEFAULTCHAIN', secretAccessKey: 'secret' };
    };
  },
}));

describe('default credential provider', () => {
  it('lazily loads the default chain once and signs with it', async () => {
    const { fetch, calls } = fakeFetch([
      { status: 200, body: { data: { agentId: 'a' } } },
      { status: 200, body: { data: { agentId: 'a' } } },
    ]);
    const c = new AgentControlPlaneClient({ endpoint: 'https://acp.example.org', region: 'us-east-1', fetch });
    expect(providerCalls.created).toBe(0);
    await c.getConfig();
    await c.getConfig();
    expect(providerCalls.created).toBe(1);
    expect(providerCalls.resolved).toBeGreaterThanOrEqual(1);
    expect(calls[0]!.headers.authorization).toMatch(/Credential=AKIDDEFAULTCHAIN\//);
  });
});
