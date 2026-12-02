import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { PolicyDeniedError } from '@acp/sdk-js';
import { MemoryStateStore, parseSummary, resumePending, reviewInvoice, type AgentClient } from '../src/agent';
import { deterministicZip, crc32 } from '../scripts/zip';
import { InvoiceReviewAgentStack } from '../infra/stack';

function fakeClient(opts: { modelText?: string; emailStatus?: string; actionStatus?: string; denyFixture?: boolean } = {}) {
  const calls: string[] = [];
  const completes: unknown[] = [];
  const ac: AgentClient = {
    startRun: async (i) => (calls.push(`start:${i.idempotencyKey}`), { id: 'run_1', agentId: 'invoice-review', stage: 'sandbox', releaseId: 'rel_1', limits: {} as never, replayed: false }),
    invokeTool: async (_r, tool, i) => {
      calls.push(`tool:${tool}:${i.idempotencyKey}`);
      if (tool === 'fixture-invoices' && opts.denyFixture) throw new PolicyDeniedError(403, { code: 'tool_not_granted', message: 'x' });
      if (tool === 'fixture-invoices') return { actionId: 'a1', status: 'succeeded', result: { fixture: { invoiceId: 'inv-1001', total: 1 } }, replayed: false };
      if (tool === 'simulated-email') return { actionId: 'a3', status: (opts.emailStatus ?? 'waiting_approval') as never, approvalId: 'apr_1', replayed: false };
      return { actionId: 'a2', status: 'succeeded', replayed: false };
    },
    invokeModel: async (_r, i) => {
      calls.push(`model:${i.model}`);
      return { actionId: 'm1', output: { role: 'assistant', content: [{ text: opts.modelText ?? '{"invoiceId":"inv-1001","exceptions":["missing PO"],"recommendation":"review"}' }] }, stopReason: 'end_turn', usage: {} as never, model: {} as never, replayed: false };
    },
    getAction: async () => ({ runId: 'run_1', actionId: 'a3', type: 'tool', target: 'simulated-email', status: (opts.actionStatus ?? 'succeeded') as never, createdAt: '', updatedAt: '' }),
    completeRun: async (_r, i) => (completes.push(i), {}),
    reportOutcome: async () => (calls.push('outcome'), {}),
    heartbeat: async () => ({ accepted: 1 }),
  };
  return { ac, calls, completes };
}
const settings = { model: 'demo-model', apMailbox: 'ap@example.org', maxOutputTokens: 256 };

describe('invoice review agent logic', () => {
  it('persists approval state and returns without blocking, then resumes', async () => {
    const { ac, calls, completes } = fakeClient();
    const store = new MemoryStateStore();
    const r = await reviewInvoice(ac, store, settings, { taskId: 't1', invoiceId: 'inv-1001' });
    expect(r).toEqual({ status: 'waiting_approval', runId: 'run_1', actionId: 'a3', approvalId: 'apr_1' });
    expect(calls).toEqual(['start:t1', 'tool:fixture-invoices:t1:fixture', 'model:demo-model', 'tool:draft-email:t1:draft', 'tool:simulated-email:t1:email']);
    expect(completes).toHaveLength(0);
    // Re-delivery of the same task is idempotent: no new run.
    expect((await reviewInvoice(ac, store, settings, { taskId: 't1', invoiceId: 'inv-1001' })).status).toBe('waiting_approval');
    expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
    const resumed = await resumePending(ac, store);
    expect(resumed).toEqual([{ taskId: 't1', outcome: 'succeeded' }]);
    expect(completes).toEqual([{ technicalStatus: 'succeeded', functionalStatus: 'passed' }]);
    expect(calls).toContain('outcome');
    expect(await resumePending(ac, store)).toEqual([]);
  });
  it('does not complete while approval is pending; rejected approvals fail functionally', async () => {
    const pending = fakeClient({ actionStatus: 'waiting_approval' });
    const store = new MemoryStateStore();
    await reviewInvoice(pending.ac, store, settings, { taskId: 't2', invoiceId: 'inv-1001' });
    expect(await resumePending(pending.ac, store)).toEqual([]);
    const rejected = fakeClient({ actionStatus: 'rejected' });
    expect(await resumePending(rejected.ac, store)).toEqual([{ taskId: 't2', outcome: 'rejected' }]);
    expect(rejected.completes[0]).toMatchObject({ functionalStatus: 'failed' });
  });
  it('treats model output as untrusted and validates structure', async () => {
    expect(parseSummary('{"invoiceId":"inv-1002","exceptions":[],"recommendation":"approve"}', 'inv-1001')).toEqual({ error: 'invoiceId mismatch' });
    expect(parseSummary('not json', 'inv-1001')).toEqual({ error: 'model output is not JSON' });
    expect(parseSummary('{"invoiceId":"inv-1001","exceptions":[1],"recommendation":"approve"}', 'inv-1001')).toHaveProperty('error');
    expect(parseSummary('```json\n{"invoiceId":"inv-1001","exceptions":[],"recommendation":"pay now"}\n```', 'inv-1001')).toHaveProperty('error');
    const bad = fakeClient({ modelText: '{"invoiceId":"inv-1001","exceptions":[],"recommendation":"pay"}' });
    const r = await reviewInvoice(bad.ac, new MemoryStateStore(), settings, { taskId: 't3', invoiceId: 'inv-1001' });
    expect(r.status).toBe('failed');
    expect(bad.calls.some((c) => c.includes('simulated-email'))).toBe(false);
    expect(bad.completes[0]).toMatchObject({ functionalStatus: 'failed' });
  });
  it('reports policy denials and rejects malformed events', async () => {
    const denied = fakeClient({ denyFixture: true });
    expect(await reviewInvoice(denied.ac, new MemoryStateStore(), settings, { taskId: 't4', invoiceId: 'inv-1001' })).toMatchObject({ status: 'failed', reason: 'denied:tool_not_granted' });
    expect(await reviewInvoice(denied.ac, new MemoryStateStore(), settings, { taskId: '../x', invoiceId: 'inv-1001' })).toMatchObject({ status: 'failed' });
  });
});

describe('build and infrastructure', () => {
  it('produces deterministic zips', () => {
    const a = deterministicZip([{ name: 'index.mjs', data: Buffer.from('x') }]);
    const b = deterministicZip([{ name: 'index.mjs', data: Buffer.from('x') }]);
    expect(a.equals(b)).toBe(true);
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
  it('synthesises a separate agent stack using the imported ACP workload role', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-asset-'));
    const zip = join(dir, 'a.zip');
    writeFileSync(zip, deterministicZip([{ name: 'index.mjs', data: Buffer.from('export const handler = async () => ({})') }]));
    const app = new App();
    const stack = new InvoiceReviewAgentStack(app, 'T', { stage: 'production', workloadRoleArn: 'arn:aws:iam::123456789012:role/acp/acp/workloads/acp-acp-invoice-review-prod', acpEndpoint: 'https://abc.execute-api.us-east-1.amazonaws.com', artifactZipPath: zip });
    const t = Template.fromStack(stack);
    t.hasResourceProperties('AWS::Lambda::Function', { FunctionName: 'invoice-review-prod', Role: 'arn:aws:iam::123456789012:role/acp/acp/workloads/acp-acp-invoice-review-prod' });
    t.resourceCountIs('AWS::IAM::Role', 0);
    t.resourceCountIs('AWS::Lambda::Alias', 1);
    t.resourceCountIs('AWS::Lambda::Version', 2);
  });
});
