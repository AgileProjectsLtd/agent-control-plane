// SPDX-License-Identifier: Apache-2.0
// Fleet mode: the `ask` logic (fake SDK client, fake model, fixed clock) and the fleet CDK stack.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AcpApiError, BudgetExceededError, PolicyDeniedError } from '@acp/sdk-js';
import { clampCalls, pickQuestion, QUESTIONS, runAsk, type AskClient, type AskSettings } from '../src/ask';
import type { ModelFn, ModelRequest } from '../src/model';
import { deterministicZip } from '../scripts/zip';
import { FleetStack, parseFleetConfig } from '../infra/fleet-stack';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
/** Clock that advances one second per reading, starting at T0. */
function clock(stepMs = 1000) {
  let t = T0 - stepMs;
  return () => new Date((t += stepMs));
}

function fakeClient(opts: { synthetic?: boolean; deny?: (call: number) => Error | undefined; startFails?: Error } = {}) {
  const calls: string[] = [];
  const permits: Array<{ model: string; maxInputTokens: number; maxOutputTokens: number; idempotencyKey: string }> = [];
  const reports: unknown[] = [];
  const completes: unknown[] = [];
  let n = 0;
  const ac: AskClient = {
    startRun: async (i) => {
      calls.push(`start:${i.idempotencyKey}`);
      if (opts.startFails) throw opts.startFails;
      return { id: 'run_1', agentId: 'fleet-01', stage: 'production', releaseId: 'rel_1', limits: {} as never, replayed: false };
    },
    requestModelPermit: async (runId, i) => {
      n++;
      calls.push(`permit:${i.idempotencyKey}`);
      permits.push({ model: i.model, maxInputTokens: i.maxInputTokens, maxOutputTokens: i.maxOutputTokens, idempotencyKey: i.idempotencyKey });
      const err = opts.deny?.(n);
      if (err) throw err;
      return {
        permitId: `act_p${n}`,
        actionId: `act_p${n}`,
        decision: 'allow',
        model: { ref: i.model, provider: 'aws-bedrock', modelId: 'vendor.model-v1:0', inferenceProfileArn: null, region: 'us-east-1', synthetic: opts.synthetic ?? false },
        invokeModelId: 'vendor.model-v1:0',
        maxInputTokens: i.maxInputTokens,
        maxOutputTokens: i.maxOutputTokens,
        reservedMicroUsd: 10,
        expiresAt: '2026-12-03T10:15:00.000Z',
        requestMetadata: { acpPermitId: `act_p${n}`, acpRunId: runId },
        replayed: false,
      };
    },
    reportModelUsage: async (_r, permitId, report) => (calls.push(`usage:${permitId}:${report.status}`), reports.push(report), { permitId, status: 'settled' }),
    completeRun: async (_r, i) => (completes.push(i), {}),
  };
  return { ac, calls, permits, reports, completes };
}

function fakeModel(opts: { throws?: Error; onCall?: () => void } = {}) {
  const requests: ModelRequest[] = [];
  const model: ModelFn = async (req) => {
    requests.push(req);
    opts.onCall?.();
    if (opts.throws) throw opts.throws;
    return { text: `Answer ${requests.length}. ${'x'.repeat(300)}`, usage: { inputTokens: 40, outputTokens: 60, latencyMs: 250, providerRequestId: `brq-${requests.length}` } };
  };
  return { model, requests };
}

const settings: AskSettings = { agentId: 'fleet-01', model: 'fleet-model', maxInputTokens: 1000, maxOutputTokens: 200 };
const later = new Date(T0 + 60_000).toISOString();

function logger() {
  const lines: string[] = [];
  return { lines, log: (l: string) => void lines.push(l), parsed: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
}

describe('fleet ask logic', () => {
  it('runs two permitted calls, reports usage, logs the contract lines and completes the run', async () => {
    const { ac, calls, permits, reports, completes } = fakeClient();
    const { model, requests } = fakeModel();
    const out = logger();
    const r = await runAsk(ac, model, settings, { notAfter: later, callsPerRun: 2, runKey: 'k1' }, { requestId: 'req-1', now: clock(), log: out.log });

    expect(calls).toEqual(['start:k1', 'permit:k1:model:1', 'usage:act_p1:succeeded', 'permit:k1:model:2', 'usage:act_p2:succeeded']);
    expect(permits).toEqual([
      { model: 'fleet-model', maxInputTokens: 1000, maxOutputTokens: 200, idempotencyKey: 'k1:model:1' },
      { model: 'fleet-model', maxInputTokens: 1000, maxOutputTokens: 200, idempotencyKey: 'k1:model:2' },
    ]);
    expect(reports).toEqual([
      { status: 'succeeded', inputTokens: 40, outputTokens: 60, latencyMs: 250, providerRequestId: 'brq-1' },
      { status: 'succeeded', inputTokens: 40, outputTokens: 60, latencyMs: 250, providerRequestId: 'brq-2' },
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ modelId: 'vendor.model-v1:0', requestMetadata: { acpPermitId: 'act_p1', acpRunId: 'run_1' }, maxTokens: 200, synthetic: false });
    expect(requests[0]!.messages[0]!.content[0]!.text).toBe(pickQuestion('k1', 1));
    expect(completes).toEqual([{ technicalStatus: 'succeeded', functionalStatus: 'passed', summary: '2 of 2 calls succeeded' }]);

    // Exact shapes and key order of the JSON log lines.
    const [c1, c2, run] = out.parsed();
    expect(out.lines).toHaveLength(3);
    expect(Object.keys(c1!)).toEqual(['fleet', 'agentId', 'runId', 'permitId', 'providerRequestId', 'status', 'inputTokens', 'outputTokens', 'latencyMs', 'question', 'answerPreview', 'at']);
    expect(c1).toEqual({ fleet: 'call', agentId: 'fleet-01', runId: 'run_1', permitId: 'act_p1', providerRequestId: 'brq-1', status: 'succeeded', inputTokens: 40, outputTokens: 60, latencyMs: 250, question: pickQuestion('k1', 1), answerPreview: `Answer 1. ${'x'.repeat(150)}`, at: expect.any(String) });
    expect((c1!.answerPreview as string).length).toBe(160);
    expect(c2).toMatchObject({ fleet: 'call', permitId: 'act_p2', providerRequestId: 'brq-2', status: 'succeeded', question: pickQuestion('k1', 2) });
    expect(run).toEqual({ fleet: 'run', agentId: 'fleet-01', runId: 'run_1', status: 'completed', calls: 2, at: expect.any(String) });
    expect(Object.keys(run!)).toEqual(['fleet', 'agentId', 'runId', 'status', 'calls', 'at']);
    expect(Number.isNaN(Date.parse(run!.at as string))).toBe(false);

    expect(r).toEqual({ runId: 'run_1', calls: [expect.objectContaining({ status: 'succeeded', permitId: 'act_p1' }), expect.objectContaining({ status: 'succeeded', permitId: 'act_p2' })] });
  });

  it('uses the Lambda request ID as the run key when none is given', async () => {
    const { ac, calls } = fakeClient();
    await runAsk(ac, fakeModel().model, settings, { notAfter: later }, { requestId: 'req-9', now: clock(), log: () => undefined });
    expect(calls).toEqual(['start:req-9', 'permit:req-9:model:1', 'usage:act_p1:succeeded']);
  });

  it('skips without starting a run at or past the deadline, or without a valid deadline', async () => {
    for (const notAfter of [new Date(T0).toISOString(), new Date(T0 - 1).toISOString(), 'not a date', undefined]) {
      const { ac, calls } = fakeClient();
      const out = logger();
      const r = await runAsk(ac, fakeModel().model, settings, { notAfter: notAfter as string, callsPerRun: 3 }, { requestId: 'req-1', now: clock(), log: out.log });
      expect(r).toEqual({ skipped: true });
      expect(calls).toEqual([]);
      expect(out.parsed()).toEqual([{ fleet: 'skipped', agentId: 'fleet-01', reason: 'past_deadline', at: expect.any(String) }]);
      expect(Object.keys(out.parsed()[0]!)).toEqual(['fleet', 'agentId', 'reason', 'at']);
    }
  });

  it('stops making calls once the deadline is reached between calls', async () => {
    let t = T0;
    const now = () => new Date(t);
    const { ac, calls, completes } = fakeClient();
    // The first model call takes until the deadline.
    const { model, requests } = fakeModel({ onCall: () => void (t = T0 + 10_000) });
    const out = logger();
    const r = await runAsk(ac, model, settings, { notAfter: new Date(T0 + 10_000).toISOString(), callsPerRun: 3, runKey: 'k2' }, { requestId: 'req-1', now, log: out.log });
    expect(requests).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('permit'))).toHaveLength(1);
    expect(completes).toEqual([{ technicalStatus: 'succeeded', functionalStatus: 'passed', summary: 'stopped at deadline after 1 of 3 calls; 1 of 3 calls succeeded' }]);
    expect(out.parsed().map((l) => l.fleet)).toEqual(['call', 'run']);
    expect(out.parsed()[1]).toMatchObject({ status: 'completed', calls: 1 });
    expect(r).toMatchObject({ runId: 'run_1', calls: [{ status: 'succeeded' }] });
  });

  it.each([
    ['PolicyDeniedError', new PolicyDeniedError(403, { code: 'model_not_granted', message: 'secret detail' }), 'model_not_granted'],
    ['BudgetExceededError', new BudgetExceededError(429, { code: 'budget_exceeded', message: 'secret detail' }), 'budget_exceeded'],
    ['AcpApiError', new AcpApiError(409, { code: 'run_not_running', message: 'secret detail' }), 'run_not_running'],
  ])('logs a %s as denied with its code, stops and completes the run as failed', async (_name, err, code) => {
    const { ac, calls, completes } = fakeClient({ deny: (n) => (n === 2 ? err : undefined) });
    const { model, requests } = fakeModel();
    const out = logger();
    const r = await runAsk(ac, model, settings, { notAfter: later, callsPerRun: 3, runKey: 'k3' }, { requestId: 'req-1', now: clock(), log: out.log });
    expect(requests).toHaveLength(1);
    expect(calls).toEqual(['start:k3', 'permit:k3:model:1', 'usage:act_p1:succeeded', 'permit:k3:model:2']);
    expect(completes).toEqual([{ technicalStatus: 'failed', functionalStatus: 'failed', summary: `denied:${code}; 1 of 3 calls succeeded` }]);
    const lines = out.parsed();
    expect(lines).toHaveLength(3);
    expect(lines[1]).toEqual({ fleet: 'call', agentId: 'fleet-01', runId: 'run_1', permitId: null, providerRequestId: null, status: 'denied', reason: code, inputTokens: 0, outputTokens: 0, latencyMs: expect.any(Number), question: pickQuestion('k3', 2), answerPreview: '', at: expect.any(String) });
    expect(Object.keys(lines[1]!)).toEqual(['fleet', 'agentId', 'runId', 'permitId', 'providerRequestId', 'status', 'reason', 'inputTokens', 'outputTokens', 'latencyMs', 'question', 'answerPreview', 'at']);
    expect(lines[2]).toMatchObject({ fleet: 'run', status: 'failed', calls: 2 });
    expect(out.lines.join('\n')).not.toContain('secret detail');
    expect(r).toMatchObject({ runId: 'run_1', calls: [{ status: 'succeeded' }, { status: 'denied', reason: code }] });
  });

  it('logs a failed model call with the error name, reports it failed and fails the run', async () => {
    const { ac, reports, completes } = fakeClient();
    const throttled = Object.assign(new Error('Rate exceeded for prompt'), { name: 'ThrottlingException' });
    const out = logger();
    await runAsk(ac, fakeModel({ throws: throttled }).model, settings, { notAfter: later, callsPerRun: 1, runKey: 'k4' }, { requestId: 'req-1', now: clock(), log: out.log });
    expect(reports).toEqual([{ status: 'failed' }]);
    expect(out.parsed()[0]).toMatchObject({ fleet: 'call', permitId: 'act_p1', providerRequestId: null, status: 'failed', reason: 'ThrottlingException', inputTokens: 0, outputTokens: 0, answerPreview: '' });
    expect(out.lines.join('\n')).not.toContain('Rate exceeded');
    expect(completes[0]).toMatchObject({ technicalStatus: 'failed', functionalStatus: 'failed' });
    expect(out.parsed()[1]).toMatchObject({ fleet: 'run', status: 'failed', calls: 1 });
  });

  it('logs a failed run without a run ID when ACP refuses to start the run', async () => {
    const { ac, calls, completes } = fakeClient({ startFails: new PolicyDeniedError(403, { code: 'agent_suspended', message: 'x' }) });
    const out = logger();
    const r = await runAsk(ac, fakeModel().model, settings, { notAfter: later, runKey: 'k5' }, { requestId: 'req-1', now: clock(), log: out.log });
    expect(r).toEqual({ runId: null, calls: [] });
    expect(calls).toEqual(['start:k5']);
    expect(completes).toEqual([]);
    expect(out.parsed()).toEqual([{ fleet: 'run', agentId: 'fleet-01', runId: null, status: 'failed', calls: 0, at: expect.any(String) }]);
  });

  it('uses the local synthetic stand-in when the permit is synthetic', async () => {
    const { ac, reports } = fakeClient({ synthetic: true });
    const { model, requests } = fakeModel();
    const out = logger();
    await runAsk(ac, model, settings, { notAfter: later, runKey: 'k6' }, { requestId: 'req-1', now: clock(), log: out.log });
    expect(requests).toHaveLength(0);
    expect(reports).toEqual([expect.objectContaining({ status: 'succeeded', latencyMs: 0 })]);
    expect(out.parsed()[0]).toMatchObject({ status: 'succeeded', providerRequestId: null });
    expect(out.parsed()[0]!.answerPreview).toContain('synthetic');
  });

  it('clamps callsPerRun to 1..3', async () => {
    expect([undefined, 0, -4, 1, 2, 2.9, 3, 7, Number.NaN, '2', 'x'].map(clampCalls)).toEqual([1, 1, 1, 1, 2, 2, 3, 3, 1, 2, 1]);
    for (const [callsPerRun, expected] of [[0, 1], [10, 3]] as const) {
      const { ac } = fakeClient();
      const { model, requests } = fakeModel();
      await runAsk(ac, model, settings, { notAfter: later, callsPerRun }, { requestId: `req-${callsPerRun}`, now: clock(), log: () => undefined });
      expect(requests).toHaveLength(expected);
    }
  });

  it('chooses short benign questions deterministically', () => {
    expect(QUESTIONS.length).toBeGreaterThanOrEqual(10);
    expect(QUESTIONS.every((q) => q.length < 200)).toBe(true);
    expect(pickQuestion('k1', 1)).toBe(pickQuestion('k1', 1));
    expect(new Set(Array.from({ length: 50 }, (_, i) => pickQuestion(`k${i}`, 1))).size).toBeGreaterThan(5);
  });
});

describe('fleet stack', () => {
  const agents = ['fleet-01', 'fleet-02', 'fleet-03'].map((agentId) => ({ agentId, roleArn: `arn:aws:iam::123456789012:role/acp/acp/workloads/acp-acp-${agentId}-prod` }));
  const synth = () => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-asset-'));
    const zip = join(dir, 'a.zip');
    writeFileSync(zip, deterministicZip([{ name: 'index.mjs', data: Buffer.from('export const ask = async () => ({})') }]));
    const app = new App();
    const stack = new FleetStack(app, 'AcpFleet', {
      env: { account: '123456789012', region: 'us-east-1' },
      installationName: 'acp',
      acpEndpoint: 'https://abc.execute-api.us-east-1.amazonaws.com',
      model: 'fleet-model',
      artifactZipPath: zip,
      agents,
    });
    return Template.fromStack(stack);
  };

  it('deploys one function per agent under its imported workload role, with a live alias that never retries', () => {
    const t = synth();
    t.resourceCountIs('AWS::Lambda::Function', 3);
    t.resourceCountIs('AWS::Lambda::Alias', 3);
    t.resourceCountIs('AWS::Lambda::Version', 3);
    t.resourceCountIs('AWS::Lambda::EventInvokeConfig', 3);
    t.resourceCountIs('AWS::Logs::LogGroup', 3);
    // Only the scheduler role is created; the workload roles are imported.
    t.resourceCountIs('AWS::IAM::Role', 1);
    for (const { agentId, roleArn } of agents) {
      t.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${agentId}-prod`,
        Handler: 'index.ask',
        Runtime: 'nodejs22.x',
        Architectures: ['arm64'],
        Timeout: 60,
        MemorySize: 256,
        Role: roleArn,
        Environment: { Variables: { AGENT_CONTROL_ENDPOINT: 'https://abc.execute-api.us-east-1.amazonaws.com', ACP_AGENT_ID: agentId, ACP_MODEL: 'fleet-model', MAX_INPUT_TOKENS: '1000', MAX_OUTPUT_TOKENS: '200' } },
      });
      t.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: `/aws/lambda/${agentId}-prod`, RetentionInDays: 7 });
    }
    t.allResourcesProperties('AWS::Lambda::Alias', { Name: 'live' });
    // Async invoke config on the alias (its qualifier is the alias name taken from the alias ARN), not the function.
    const aliases = t.findResources('AWS::Lambda::Alias');
    const configs = Object.values(t.findResources('AWS::Lambda::EventInvokeConfig'));
    for (const c of configs) {
      expect(c.Properties).toMatchObject({ MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 120 });
      expect(c.Properties.Qualifier['Fn::Select'][0]).toBe(7);
      expect(Object.keys(aliases)).toContain(c.Properties.Qualifier['Fn::Select'][1]['Fn::Split'][1].Ref);
    }
    t.allResources('AWS::Logs::LogGroup', { DeletionPolicy: 'Delete' });
  });

  it('creates the schedule group and a scheduler role that may invoke only the aliases', () => {
    const t = synth();
    t.hasResourceProperties('AWS::Scheduler::ScheduleGroup', { Name: 'acp-acp-fleet' });
    t.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'acp-acp-fleet-scheduler',
      AssumeRolePolicyDocument: { Statement: [{ Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { Service: 'scheduler.amazonaws.com' }, Condition: { StringEquals: { 'aws:SourceAccount': '123456789012' } } }] },
    });
    const aliases = Object.keys(t.findResources('AWS::Lambda::Alias'));
    expect(aliases).toHaveLength(3);
    const policies = Object.values(t.findResources('AWS::IAM::Policy'));
    expect(policies).toHaveLength(1);
    const statements = policies[0]!.Properties.PolicyDocument.Statement;
    expect(statements).toEqual([{ Action: 'lambda:InvokeFunction', Effect: 'Allow', Resource: aliases.map((id) => ({ Ref: id })) }]);
  });

  it('outputs the fleet functions, scheduler role and schedule group, and tags resources', () => {
    const t = synth();
    const outputs = t.findOutputs('*');
    expect(Object.keys(outputs).sort()).toEqual(['FleetFunctions', 'ScheduleGroupName', 'SchedulerRoleArn']);
    expect(outputs.ScheduleGroupName!.Value).toBe('acp-acp-fleet');
    expect(outputs.SchedulerRoleArn!.Value).toEqual({ 'Fn::GetAtt': [expect.stringMatching(/^SchedulerRole/), 'Arn'] });
    const json = JSON.stringify(outputs.FleetFunctions!.Value);
    for (const key of ['agentId', 'functionName', 'functionArn', 'version', 'aliasArn', 'fleet-01', 'fleet-02', 'fleet-03']) expect(json).toContain(key);
    for (const type of ['AWS::Lambda::Function', 'AWS::IAM::Role', 'AWS::Logs::LogGroup']) {
      t.allResourcesProperties(type, {
        Tags: Match.arrayWith([
          { Key: 'acp:fleet', Value: 'acp' },
          { Key: 'Application', Value: 'acp-fleet-test' },
          { Key: 'ManagedBy', Value: 'fleet test - not Agent Control Plane' },
        ]),
      });
    }
    t.hasResourceProperties('AWS::Scheduler::ScheduleGroup', { Tags: Match.arrayWith([{ Key: 'acp:fleet', Value: 'acp' }]) });
  });

  it('validates the fleet config', () => {
    const ok = { stackName: 'AcpFleet', installationName: 'acp', account: '123456789012', region: 'us-east-1', acpEndpoint: 'https://abc.execute-api.us-east-1.amazonaws.com', model: 'fleet-model', artifactZipPath: '/tmp/a.zip', agents };
    expect(parseFleetConfig(ok)).toEqual({ ...ok, maxInputTokens: undefined, maxOutputTokens: undefined });
    expect(() => parseFleetConfig({ ...ok, agents: [] })).toThrow(/agents/);
    expect(() => parseFleetConfig({ ...ok, agents: [agents[0], agents[0]] })).toThrow(/repeated/);
    expect(() => parseFleetConfig({ ...ok, agents: [{ agentId: 'x'.repeat(60), roleArn: agents[0]!.roleArn }] })).toThrow(/agentId/);
    expect(() => parseFleetConfig({ ...ok, account: '1', maxOutputTokens: 0 })).toThrow(/account.*maxOutputTokens/);
  });
});
