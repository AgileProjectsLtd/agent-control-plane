import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { PolicyDeniedError } from '@acp/sdk-js';
import { MemoryStateStore, parseSummary, resumePending, reviewInvoice as review, type AgentClient, type AgentSettings, type StateStore, type TaskEvent } from '../src/agent';
import { syntheticModel, type ModelFn, type ModelRequest } from '../src/model';
import { deterministicZip, crc32 } from '../scripts/zip';
import { InvoiceReviewAgentStack } from '../infra/stack';

function fakeModel(opts: { text?: string; throws?: Error; usage?: { inputTokens: number; outputTokens: number } } = {}) {
  const requests: ModelRequest[] = [];
  const model: ModelFn = async (req) => {
    requests.push(req);
    if (opts.throws) throw opts.throws;
    return { text: opts.text ?? '{"invoiceId":"inv-1001","exceptions":["missing PO"],"recommendation":"review"}', usage: { latencyMs: 7, providerRequestId: 'brq-1', ...(opts.usage ?? { inputTokens: 120, outputTokens: 30 }) } };
  };
  return { model, requests };
}

function fakeClient(opts: { emailStatus?: string; actionStatus?: string; denyFixture?: boolean; denyPermit?: boolean } = {}) {
  const calls: string[] = [];
  const completes: unknown[] = [];
  const reports: unknown[] = [];
  const ac: AgentClient = {
    startRun: async (i) => (calls.push(`start:${i.idempotencyKey}`), { id: 'run_1', agentId: 'invoice-review', stage: 'sandbox', releaseId: 'rel_1', limits: {} as never, replayed: false }),
    invokeTool: async (_r, tool, i) => {
      calls.push(`tool:${tool}:${i.idempotencyKey}`);
      if (tool === 'fixture-invoices' && opts.denyFixture) throw new PolicyDeniedError(403, { code: 'tool_not_granted', message: 'x' });
      if (tool === 'fixture-invoices') return { actionId: 'a1', status: 'succeeded', result: { fixture: { invoiceId: 'inv-1001', total: 1 } }, replayed: false };
      if (tool === 'simulated-email') return { actionId: 'a3', status: (opts.emailStatus ?? 'waiting_approval') as never, approvalId: 'apr_1', replayed: false };
      return { actionId: 'a2', status: 'succeeded', replayed: false };
    },
    requestModelPermit: async (runId, i) => {
      calls.push(`permit:${i.model}:${i.idempotencyKey}`);
      if (opts.denyPermit) throw new PolicyDeniedError(403, { code: 'model_not_granted', message: 'x' });
      return {
        permitId: 'act_p1',
        actionId: 'act_p1',
        decision: 'allow',
        model: { ref: i.model, provider: 'aws-bedrock', modelId: 'vendor.model-v1:0', inferenceProfileArn: null, region: 'us-east-1', synthetic: false },
        invokeModelId: 'vendor.model-v1:0',
        maxInputTokens: i.maxInputTokens,
        maxOutputTokens: i.maxOutputTokens,
        reservedMicroUsd: 10,
        expiresAt: '2026-01-01T00:15:00.000Z',
        requestMetadata: { acpPermitId: 'act_p1', acpRunId: runId },
        replayed: false,
      };
    },
    reportModelUsage: async (_r, permitId, report) => (calls.push(`usage:${permitId}:${report.status}`), reports.push(report), { permitId, status: 'settled' }),
    getAction: async () => ({ runId: 'run_1', actionId: 'a3', type: 'tool', target: 'simulated-email', status: (opts.actionStatus ?? 'succeeded') as never, createdAt: '', updatedAt: '' }),
    completeRun: async (_r, i) => (completes.push(i), {}),
    reportOutcome: async () => (calls.push('outcome'), {}),
    heartbeat: async () => ({ accepted: 1 }),
  };
  return { ac, calls, completes, reports };
}
const settings: AgentSettings = { model: 'primary-model', apMailbox: 'ap@example.org', maxOutputTokens: 256, maxInputTokens: 4000 };
const reviewInvoice = (ac: AgentClient, store: StateStore, s: AgentSettings, event: TaskEvent, model: ModelFn = fakeModel().model) => review(ac, model, store, s, event);

describe('invoice review agent logic', () => {
  it('persists approval state and returns without blocking, then resumes', async () => {
    const { ac, calls, completes } = fakeClient();
    const store = new MemoryStateStore();
    const r = await reviewInvoice(ac, store, settings, { taskId: 't1', invoiceId: 'inv-1001' });
    expect(r).toEqual({ status: 'waiting_approval', runId: 'run_1', actionId: 'a3', approvalId: 'apr_1' });
    expect(calls).toEqual(['start:t1', 'tool:fixture-invoices:t1:fixture', 'permit:primary-model:t1:model:1', 'usage:act_p1:succeeded', 'tool:draft-email:t1:draft', 'tool:simulated-email:t1:email']);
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
    const bad = fakeClient();
    const r = await reviewInvoice(bad.ac, new MemoryStateStore(), settings, { taskId: 't3', invoiceId: 'inv-1001' }, fakeModel({ text: '{"invoiceId":"inv-1001","exceptions":[],"recommendation":"pay"}' }).model);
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

describe('model calls with an ACP permit', () => {
  it('calls the model itself with the permit fields and reports the provider usage', async () => {
    const { ac, reports } = fakeClient();
    const { model, requests } = fakeModel();
    await reviewInvoice(ac, new MemoryStateStore(), settings, { taskId: 't5', invoiceId: 'inv-1001' }, model);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ modelId: 'vendor.model-v1:0', requestMetadata: { acpPermitId: 'act_p1', acpRunId: 'run_1' }, maxTokens: 256, synthetic: false });
    expect(requests[0]!.messages[0]!.content[0]!.text).toContain('inv-1001');
    expect(reports).toEqual([{ status: 'succeeded', inputTokens: 120, outputTokens: 30, latencyMs: 7, providerRequestId: 'brq-1' }]);
  });
  it('reports a failed model call and fails the run without sending email', async () => {
    const { ac, calls, completes, reports } = fakeClient();
    const throttled = Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' });
    const r = await reviewInvoice(ac, new MemoryStateStore(), settings, { taskId: 't6', invoiceId: 'inv-1001' }, fakeModel({ throws: throttled }).model);
    expect(r).toEqual({ status: 'failed', runId: 'run_1', reason: 'ThrottlingException' });
    expect(reports).toEqual([{ status: 'failed' }]);
    expect(calls.some((c) => c.includes('email'))).toBe(false);
    expect(completes[0]).toMatchObject({ technicalStatus: 'failed' });
  });
  it('does not call the model when the permit is denied', async () => {
    const { ac, calls } = fakeClient({ denyPermit: true });
    const { model, requests } = fakeModel();
    expect(await reviewInvoice(ac, new MemoryStateStore(), settings, { taskId: 't7', invoiceId: 'inv-1001' }, model)).toMatchObject({ status: 'failed', reason: 'denied:model_not_granted' });
    expect(requests).toHaveLength(0);
    expect(calls.some((c) => c.startsWith('usage'))).toBe(false);
  });
  it('refuses prompts that could exceed the permit input limit before asking for a permit', async () => {
    const { ac, calls } = fakeClient();
    const { model, requests } = fakeModel();
    const r = await reviewInvoice(ac, new MemoryStateStore(), { ...settings, maxInputTokens: 300 }, { taskId: 't8', invoiceId: 'inv-1001' }, model);
    expect(r).toMatchObject({ status: 'failed', reason: 'input too large for the model permit' });
    expect(requests).toHaveLength(0);
    expect(calls.some((c) => c.startsWith('permit'))).toBe(false);
  });
  it('the synthetic stand-in for the demo model stays within the permit and is labelled', async () => {
    const reply = await syntheticModel({ modelId: 'acp-synthetic-v1', requestMetadata: {}, maxTokens: 8, synthetic: true, system: [{ text: 's' }], messages: [{ role: 'user', content: [{ text: 'Review invoice inv-1002.' }] }] });
    expect(reply.text).toContain('synthetic');
    expect(reply.text).toContain('inv-1002');
    expect(reply.usage.outputTokens).toBeLessThanOrEqual(8);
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
