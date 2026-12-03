// SPDX-License-Identifier: Apache-2.0
// Fleet-mode `ask` logic: one invocation is one ACP run of one to three short model calls, each with an ACP permit
// and a usage report. Used by the fleet test to put realistic, benign traffic on many agents. Every event is
// written as one JSON line (the fleet driver reads them from CloudWatch Logs).
import { createHash } from 'node:crypto';
import { AcpApiError, withModelPermit, type AgentControlPlaneClient, type ModelPermit } from '@acp/sdk-js';
import { syntheticModel, type ModelFn } from './model';

export type AskClient = Pick<AgentControlPlaneClient, 'startRun' | 'requestModelPermit' | 'reportModelUsage' | 'completeRun'>;

export interface AskEvent {
  /** ISO time: no run and no model call is started at or after it. */
  notAfter: string;
  /** Model calls in this run, clamped to 1..3 (default 1). */
  callsPerRun?: number;
  /** Run idempotency key; defaults to the Lambda request ID. */
  runKey?: string;
}

export interface AskSettings {
  agentId: string;
  /** ACP catalogue alias granted to the agent (not a Bedrock model ID). */
  model: string;
  maxInputTokens: number;
  maxOutputTokens: number;
}

export interface AskContext {
  /** Fallback run idempotency key (the Lambda `awsRequestId`). */
  requestId: string;
  now?: () => Date;
  /** Receives one JSON line per event. */
  log?: (line: string) => void;
}

export interface CallSummary {
  agentId: string;
  runId: string;
  permitId: string | null;
  providerRequestId: string | null;
  status: 'succeeded' | 'failed' | 'denied';
  reason?: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  question: string;
  answerPreview: string;
}

export type AskResult = { runId: string | null; calls: CallSummary[] } | { skipped: true };

/** Short, benign, generic questions. One is chosen deterministically per call. */
export const QUESTIONS: readonly string[] = [
  'In two or three sentences, how do you write a clear invoice exception note?',
  'In two or three sentences, what is a purchase order?',
  'In two or three sentences, what is the difference between an invoice and a receipt?',
  'In two or three sentences, what does three-way matching mean in accounts payable?',
  'In two or three sentences, why do invoices carry payment terms such as net 30?',
  'In two or three sentences, what is a credit note?',
  'In two or three sentences, how should a team keep a vendor master list tidy?',
  'In two or three sentences, what makes a good summary of a long email thread?',
  'In two or three sentences, what is a goods received note?',
  'In two or three sentences, why is it useful to record who approved a payment?',
  'In two or three sentences, what is a remittance advice?',
  'In two or three sentences, how do you politely ask a supplier for a corrected invoice?',
];

const SYSTEM_PROMPT = 'You are a concise assistant. Answer in two or three plain sentences.';
const PREVIEW_CHARS = 160;

/** Clamps `callsPerRun` to an integer in 1..3 (default 1). */
export function clampCalls(n: unknown): number {
  const v = Math.trunc(Number(n ?? 1));
  return Number.isFinite(v) ? Math.min(3, Math.max(1, v)) : 1;
}

/** Deterministic question for a run key and 1-based call number. */
export function pickQuestion(runKey: string, call: number): string {
  const h = createHash('sha256').update(`${runKey}:${call}`).digest();
  return QUESTIONS[h.readUInt32BE(0) % QUESTIONS.length]!;
}

export async function runAsk(ac: AskClient, model: ModelFn, settings: AskSettings, event: AskEvent, ctx: AskContext): Promise<AskResult> {
  const now = ctx.now ?? (() => new Date());
  const log = ctx.log ?? ((line: string) => console.log(line));
  const emit = (o: Record<string, unknown>) => log(JSON.stringify({ ...o, at: now().toISOString() }));
  const { agentId } = settings;
  // A missing or unparseable deadline counts as passed: the agent never runs without one.
  const deadline = Date.parse(event?.notAfter ?? '');
  const pastDeadline = () => !Number.isFinite(deadline) || now().getTime() >= deadline;
  if (pastDeadline()) {
    emit({ fleet: 'skipped', agentId, reason: 'past_deadline' });
    return { skipped: true };
  }
  const key = typeof event.runKey === 'string' && event.runKey ? event.runKey : ctx.requestId;
  const wanted = clampCalls(event.callsPerRun);

  let runId: string;
  try {
    runId = (await ac.startRun({ idempotencyKey: key })).id;
  } catch {
    // No run was started (e.g. the agent is suspended or ACP is unreachable): nothing to complete.
    emit({ fleet: 'run', agentId, runId: null, status: 'failed', calls: 0 });
    return { runId: null, calls: [] };
  }

  const calls: CallSummary[] = [];
  let stop: string | undefined;
  for (let i = 1; i <= wanted; i++) {
    if (pastDeadline()) {
      stop = `stopped at deadline after ${calls.length} of ${wanted} calls`;
      break;
    }
    const question = pickQuestion(key, i);
    const started = now().getTime();
    let permit: ModelPermit | undefined;
    let call: CallSummary;
    try {
      const { result, usage } = await withModelPermit(ac, runId, { model: settings.model, maxInputTokens: settings.maxInputTokens, maxOutputTokens: settings.maxOutputTokens, idempotencyKey: `${key}:model:${i}` }, async (p) => {
        permit = p;
        const fn = p.model.synthetic ? syntheticModel : model;
        const reply = await fn({
          modelId: p.invokeModelId,
          requestMetadata: p.requestMetadata,
          maxTokens: p.maxOutputTokens,
          synthetic: p.model.synthetic,
          system: [{ text: SYSTEM_PROMPT }],
          messages: [{ role: 'user', content: [{ text: question }] }],
        });
        return { result: reply.text, usage: reply.usage };
      });
      call = {
        agentId,
        runId,
        permitId: permit!.permitId,
        providerRequestId: usage.providerRequestId ?? null,
        status: 'succeeded',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        latencyMs: usage.latencyMs ?? now().getTime() - started,
        question,
        answerPreview: result.slice(0, PREVIEW_CHARS),
      };
    } catch (e) {
      // ACP errors (PolicyDeniedError, BudgetExceededError and other API errors) are denials and end the run;
      // anything else is a failed model call. Only the error code or name is logged, never a message body.
      const code = e instanceof AcpApiError ? e.code : undefined;
      call = {
        agentId,
        runId,
        permitId: permit?.permitId ?? null,
        providerRequestId: null,
        status: code ? 'denied' : 'failed',
        reason: code ?? ((e as Error)?.name || 'Error'),
        inputTokens: 0,
        outputTokens: 0,
        latencyMs: now().getTime() - started,
        question,
        answerPreview: '',
      };
      if (code) stop = `denied:${code}`;
    }
    calls.push(call);
    emit({ fleet: 'call', ...call });
    if (stop) break;
  }

  const ok = calls.filter((c) => c.status === 'succeeded').length;
  const allOk = ok === calls.length;
  const technicalStatus = allOk ? 'succeeded' : 'failed';
  const functionalStatus = !allOk ? 'failed' : calls.length ? 'passed' : 'unknown';
  const summary = stop ? `${stop}; ${ok} of ${wanted} calls succeeded` : `${ok} of ${wanted} calls succeeded`;
  const completed = await ac.completeRun(runId, { technicalStatus, functionalStatus, summary }).then(
    () => true,
    () => false,
  );
  emit({ fleet: 'run', agentId, runId, status: completed && allOk ? 'completed' : 'failed', calls: calls.length });
  return { runId, calls };
}
