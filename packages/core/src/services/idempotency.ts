// SPDX-License-Identifier: Apache-2.0
// Idempotency keys scoped to authenticated agent, stage, route and normalised request hash.
import { LIMITS } from '@acp/contracts';
import { hashCanonical } from '@acp/config';
import type { AppContext } from '../ports';
import { AcpError, ConditionFailedError, invalid, contention } from '../errors';
import { epochSeconds } from '../ids';
import { notExists, attrIs } from '../store';

export interface IdempotencyRecord {
  status: 'in_progress' | 'complete';
  requestHash: string;
  result?: { status: number; body: unknown };
}

export function validateIdempotencyKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 1 || key.length > LIMITS.idempotencyKeyMaxLength || !/^[\x21-\x7e]+$/.test(key)) {
    throw invalid(`idempotencyKey must be 1-${LIMITS.idempotencyKeyMaxLength} printable ASCII characters`);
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
    if (!existing) throw contention('idempotency record changed; retry');
    if (existing.requestHash !== requestHash) throw new AcpError('idempotency_conflict', 'idempotency key reused with a different payload');
    if (existing.status !== 'complete') throw contention('a request with this idempotency key is still in progress');
    const result = existing.result as { status: number; body: unknown };
    return { status: result.status, body: result.body, replayed: true };
  }
  const complete = (result: { status: number; body: unknown }) =>
    ctx.store.put('runs', { pk, sk: 'IDEM', status: 'complete', requestHash, scope, result, ttl }, attrIs('status', 'in_progress'));
  let outcome: { status: number; body: T; store?: unknown };
  try {
    outcome = await fn();
  } catch (e) {
    // Definitive decisions (denials, validation) and unknown outcomes are replayed identically:
    // retrying an unknown outcome could repeat a side effect.
    if (e instanceof AcpError && ((e.status < 500 && !e.retryable) || e.code === 'outcome_unknown')) {
      await complete({ status: e.status, body: { error: { code: e.code, message: e.message, retryable: false } } });
      throw e;
    }
    // Transient failure before any side effect: allow a retry with the same key.
    await ctx.store.delete('runs', pk, 'IDEM', attrIs('status', 'in_progress')).catch(() => undefined);
    throw e;
  }
  await complete({ status: outcome.status, body: outcome.store ?? outcome.body });
  return { status: outcome.status, body: outcome.body, replayed: false };
}
