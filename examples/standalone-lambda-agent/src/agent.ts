// SPDX-License-Identifier: Apache-2.0
// Invoice Review reference agent: application logic owned by the agent team, not by ACP.
// Every tool request is authorised and executed by the ACP tool gateway. Every model call needs an ACP permit first:
// the agent then calls Amazon Bedrock itself (its role may invoke only the approved models) and reports the usage.
import { PolicyDeniedError, withModelPermit, type AgentControlPlaneClient } from '@acp/sdk-js';
import type { ModelFn } from './model';

export type AgentClient = Pick<AgentControlPlaneClient, 'startRun' | 'requestModelPermit' | 'reportModelUsage' | 'invokeTool' | 'getAction' | 'completeRun' | 'reportOutcome' | 'heartbeat'>;

export interface PendingState {
  taskId: string;
  runId: string;
  actionId: string;
  approvalId?: string;
  status: 'waiting_approval' | 'completed';
  outcome?: string;
  updatedAt: string;
}

/** Durable resume state owned by the agent application (its own table, not ACP's). */
export interface StateStore {
  get(taskId: string): Promise<PendingState | undefined>;
  put(state: PendingState): Promise<void>;
  listPending(limit: number): Promise<PendingState[]>;
}

export interface TaskEvent {
  taskId: string;
  invoiceId: string;
}

export interface ExceptionSummary {
  invoiceId: string;
  exceptions: string[];
  recommendation: 'approve' | 'review' | 'reject';
}

export interface AgentSettings {
  /** ACP catalogue alias granted in the Agent Card (not a Bedrock model ID). */
  model: string;
  apMailbox: string;
  maxOutputTokens: number;
  /** Input token ceiling requested in the permit; prompts longer than this many characters are refused. */
  maxInputTokens: number;
}

const TASK_RE = /^[A-Za-z0-9_-]{1,80}$/;
const INVOICE_RE = /^inv-\d{4}$/;

/** Treats model output as untrusted: strict structural validation, no extra fields. */
export function parseSummary(text: string, invoiceId: string): ExceptionSummary | { error: string } {
  let v: unknown;
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    v = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
  } catch {
    return { error: 'model output is not JSON' };
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'model output is not an object' };
  const o = v as Record<string, unknown>;
  if (o.invoiceId !== invoiceId) return { error: 'invoiceId mismatch' };
  if (!Array.isArray(o.exceptions) || o.exceptions.length > 20 || o.exceptions.some((e) => typeof e !== 'string' || e.length > 300)) return { error: 'exceptions must be up to 20 short strings' };
  if (!['approve', 'review', 'reject'].includes(o.recommendation as string)) return { error: 'recommendation must be approve, review or reject' };
  return { invoiceId, exceptions: o.exceptions as string[], recommendation: o.recommendation as ExceptionSummary['recommendation'] };
}

export function renderEmail(s: ExceptionSummary): { subject: string; body: string } {
  const lines = s.exceptions.length ? s.exceptions.map((e) => `- ${e.replace(/[\r\n]+/g, ' ')}`).join('\n') : '- none';
  return { subject: `Invoice ${s.invoiceId}: ${s.recommendation}`, body: `Exception summary for ${s.invoiceId} (prepared by the Invoice Review Agent):\n${lines}\n\nRecommendation: ${s.recommendation}.` };
}

export type TaskResult =
  | { status: 'waiting_approval'; runId: string; actionId: string; approvalId?: string }
  | { status: 'completed'; runId: string; outcome: string }
  | { status: 'failed'; runId?: string; reason: string };

const PROMPT_TEMPLATE_MARGIN = 256;
const SYSTEM_PROMPT = 'You review invoices. Reply ONLY with JSON: {"invoiceId": string, "exceptions": string[], "recommendation": "approve"|"review"|"reject"}.';

export async function reviewInvoice(ac: AgentClient, model: ModelFn, store: StateStore, settings: AgentSettings, event: TaskEvent, now: () => Date = () => new Date()): Promise<TaskResult> {
  if (!TASK_RE.test(event?.taskId ?? '') || !INVOICE_RE.test(event?.invoiceId ?? '')) return { status: 'failed', reason: 'invalid task event' };
  const existing = await store.get(event.taskId);
  if (existing) return existing.status === 'waiting_approval' ? { status: 'waiting_approval', runId: existing.runId, actionId: existing.actionId, approvalId: existing.approvalId } : { status: 'completed', runId: existing.runId, outcome: existing.outcome ?? 'completed' };
  const key = event.taskId;
  const run = await ac.startRun({ idempotencyKey: key });
  try {
    const fixture = await ac.invokeTool(run.id, 'fixture-invoices', { input: { resourceId: event.invoiceId }, idempotencyKey: `${key}:fixture` });
    if (fixture.status !== 'succeeded') throw new Error(`fixture read ${fixture.status}`);
    const invoice = (fixture.result as { fixture?: unknown })?.fixture;
    const userText = `Review invoice ${event.invoiceId}. Data: ${JSON.stringify(invoice)}`;
    // UTF-8 bytes (plus a margin for the chat template) bound the token count from above, so the call stays
    // within the permit's input limit. Exceeding a permit trips ACP's model circuit breaker.
    if (Buffer.byteLength(SYSTEM_PROMPT + userText, 'utf8') + PROMPT_TEMPLATE_MARGIN > settings.maxInputTokens) {
      await ac.completeRun(run.id, { technicalStatus: 'failed', summary: 'input too large for the model permit' });
      return { status: 'failed', runId: run.id, reason: 'input too large for the model permit' };
    }
    const { result: text } = await withModelPermit(ac, run.id, { model: settings.model, maxInputTokens: settings.maxInputTokens, maxOutputTokens: settings.maxOutputTokens, idempotencyKey: `${key}:model:1` }, async (permit) => {
      const reply = await model({
        modelId: permit.invokeModelId,
        requestMetadata: permit.requestMetadata,
        maxTokens: permit.maxOutputTokens,
        synthetic: permit.model.synthetic,
        system: [{ text: SYSTEM_PROMPT }],
        messages: [{ role: 'user', content: [{ text: userText }] }],
      });
      return { result: reply.text, usage: reply.usage };
    });
    const summary = parseSummary(text, event.invoiceId);
    if ('error' in summary) {
      await ac.completeRun(run.id, { technicalStatus: 'succeeded', functionalStatus: 'failed', summary: summary.error });
      return { status: 'failed', runId: run.id, reason: summary.error };
    }
    const email = renderEmail(summary);
    await ac.invokeTool(run.id, 'draft-email', { input: { recipient: settings.apMailbox, ...email }, idempotencyKey: `${key}:draft` });
    const send = await ac.invokeTool(run.id, 'simulated-email', { input: { recipient: settings.apMailbox, ...email }, idempotencyKey: `${key}:email` });
    if (send.status === 'waiting_approval') {
      await store.put({ taskId: key, runId: run.id, actionId: send.actionId, approvalId: send.approvalId, status: 'waiting_approval', updatedAt: now().toISOString() });
      await ac.heartbeat(run.id, [{ eventId: `${key}-awaiting-approval`, type: 'step', at: now().toISOString(), attributes: { step: 'awaiting_approval' } }]);
      return { status: 'waiting_approval', runId: run.id, actionId: send.actionId, approvalId: send.approvalId };
    }
    await ac.completeRun(run.id, { technicalStatus: 'succeeded', functionalStatus: 'passed' });
    await store.put({ taskId: key, runId: run.id, actionId: send.actionId, status: 'completed', outcome: send.status, updatedAt: now().toISOString() });
    return { status: 'completed', runId: run.id, outcome: send.status };
  } catch (e) {
    const reason = e instanceof PolicyDeniedError ? `denied:${e.code}` : (e as Error).name;
    await ac.completeRun(run.id, { technicalStatus: 'failed', summary: reason }).catch(() => undefined);
    return { status: 'failed', runId: run.id, reason };
  }
}

/**
 * Durable resume: called on a schedule by the application. Polls each pending approval
 * once (no long blocking) and completes runs whose action reached a terminal state.
 */
export async function resumePending(ac: AgentClient, store: StateStore, now: () => Date = () => new Date(), limit = 25): Promise<Array<{ taskId: string; outcome: string }>> {
  const done: Array<{ taskId: string; outcome: string }> = [];
  for (const p of await store.listPending(limit)) {
    const a = await ac.getAction(p.runId, p.actionId);
    if (a.status === 'waiting_approval' || a.status === 'dispatching') continue;
    if (a.status === 'succeeded') {
      await ac.completeRun(p.runId, { technicalStatus: 'succeeded', functionalStatus: 'passed' });
      await ac.reportOutcome(p.runId, { outcomeId: `${p.taskId}-reviewed`, type: 'reviewed_invoice_accepted', success: true });
    } else if (a.status === 'rejected') {
      await ac.completeRun(p.runId, { technicalStatus: 'succeeded', functionalStatus: 'failed', summary: 'approver rejected the email' });
    } else if (a.status === 'expired' || a.status === 'cancelled') {
      await ac.completeRun(p.runId, { technicalStatus: 'cancelled', summary: `approval ${a.status}` });
    } else {
      // failed / outcome_unknown: never blindly retried; surfaced for operator reconciliation.
      await ac.completeRun(p.runId, { technicalStatus: 'failed', summary: `action ${a.status}` });
    }
    await store.put({ ...p, status: 'completed', outcome: a.status, updatedAt: now().toISOString() });
    done.push({ taskId: p.taskId, outcome: a.status });
  }
  return done;
}

export class MemoryStateStore implements StateStore {
  readonly items = new Map<string, PendingState>();
  async get(taskId: string) {
    return this.items.get(taskId);
  }
  async put(s: PendingState) {
    this.items.set(s.taskId, { ...s });
  }
  async listPending(limit: number) {
    return [...this.items.values()].filter((s) => s.status === 'waiting_approval').slice(0, limit);
  }
}
