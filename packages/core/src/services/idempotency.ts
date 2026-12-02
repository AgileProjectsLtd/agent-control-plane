// SPDX-License-Identifier: Apache-2.0
// Idempotency keys scoped to authenticated agent, stage, route and normalised request hash.
import { LIMITS } from '@acp/contracts';
import { hashCanonical } from '@acp/config';
import type { AppContext } from '../ports';
import { AcpError, ConditionFailedError } from '../errors';
import { epochSeconds } from '../ids';
import { notExists, attrIs } from '../store';

export interface IdempotencyRecord {
  status: 'in_progress' | 'complete';
  requestHash: string;
  result?: { status: number; body: unknown };
}

export function validateIdempotencyKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 1 || key.length > LIMITS.idempotencyKeyMaxLength || !/^[\x21-\x7e]+$/.test(key)) {
    throw new AcpError('validation_failed', `idempotencyKey must be 1-${LIMITS.idempotencyKeyMaxLength} printable ASCII characters`, { status: 422 });
  }
  return key;
}

/**
 * Runs `fn` at most once per (scope, key). A replay with the same request hash returns the
 * stored result; a different payload returns 409; a concurrent in-flight request returns 409.
 * Results stored here never include prompts or model output.
 */
export async function withIdempotency<T>(
  ctx: AppContext,
  scope: string,
  key: string,
  request: unknown,
  fn: () => Promise<{ status: number; body: T; store?: unknown }>,
): Promise<{ status: number; body: T | unknown; replayed: boolean }> {
  const requestHash = hashCanonical(request);
  const pk = `IDEM#${hashCanonical({ scope, key })}`;
  const ttl = epochSeconds(ctx.clock.now()) + 7 * 86400;
  try {
    await ctx.store.put('runs', { pk, sk: 'IDEM', status: 'in_progress', requestHash, scope, createdAt: ctx.clock.now().toISOString(), ttl }, notExists);
  } catch (e) {
    if (!(e instanceof ConditionFailedError)) throw e;
    const existing = await ctx.store.get('runs', pk, 'IDEM');
    if (!existing) throw new AcpError('conflict', 'idempotency record changed; retry', { status: 409, retryable: true });
    if (existing.requestHash !== requestHash) throw new AcpError('idempotency_conflict', 'idempotency key reused with a different payload', { status: 409 });
    if (existing.status !== 'complete') throw new AcpError('conflict', 'a request with this idempotency key is still in progress', { status: 409, retryable: true });
    const result = existing.result as { status: number; body: unknown };
    return { status: result.status, body: result.body, replayed: true };
  }
  let outcome: { status: number; body: T; store?: unknown };
  try {
    outcome = await fn();
  } catch (e) {
    if (e instanceof AcpError && e.status < 500 && !e.retryable) {
      // Definitive decisions (denials, validation) are replayed identically.
      const body = { error: { code: e.code, message: e.message, retryable: false } };
      await ctx.store.put('runs', { pk, sk: 'IDEM', status: 'complete', requestHash, scope, result: { status: e.status, body }, ttl }, attrIs('status', 'in_progress'));
      throw e;
    }
    if (e instanceof AcpError && e.code === 'outcome_unknown') {
      const body = { error: { code: e.code, message: e.message, retryable: false } };
      await ctx.store.put('runs', { pk, sk: 'IDEM', status: 'complete', requestHash, scope, result: { status: e.status, body }, ttl }, attrIs('status', 'in_progress'));
      throw e;
    }
    // Transient failure before any side effect: allow a retry with the same key.
    await ctx.store.delete('runs', pk, 'IDEM', attrIs('status', 'in_progress')).catch(() => undefined);
    throw e;
  }
  await ctx.store.put('runs', { pk, sk: 'IDEM', status: 'complete', requestHash, scope, result: { status: outcome.status, body: outcome.store ?? outcome.body }, ttl }, attrIs('status', 'in_progress'));
  return { status: outcome.status, body: outcome.body, replayed: false };
}
