// SPDX-License-Identifier: Apache-2.0
// Anonymous demo sessions. The browser holds only an opaque high-entropy token in an
// HttpOnly cookie; the server stores its SHA-256. Workspace and role are always resolved
// server-side from that record. Expiry (inactivity and absolute) is enforced on every
// request, independent of asynchronous DynamoDB TTL deletion.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DEMO_LIMITS, DEMO_ROLES, type DemoRole } from '@acp/contracts';
import { AcpError, ConditionFailedError, notExists, revisionIs, type TableStore } from '@acp/core';

export type Limits = typeof DEMO_LIMITS;

export interface SessionRecord {
  tokenHash: string;
  workspaceId: string;
  generation: number;
  role: DemoRole;
  csrfHash: string;
  createdAt: string;
  lastActiveAt: string;
  absoluteExpiresAt: string;
  revision: number;
}

export interface WorkspaceRecord {
  workspaceId: string;
  generation: number;
  status: 'active' | 'revoked';
  createdAt: string;
  absoluteExpiresAt: string;
  slot: number;
  revision: number;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const newWorkspaceId = () => randomBytes(15).toString('hex').slice(0, 24).replace(/[^a-z0-9]/g, 'a');
const epoch = (d: Date) => Math.floor(d.getTime() / 1000);

export class DemoSessions {
  constructor(
    private readonly store: TableStore,
    private readonly limits: Limits,
    private readonly now: () => Date,
  ) {}

  /** Enforces the global hourly admission quota for new sessions (atomic counter). */
  async admit(): Promise<void> {
    const hour = this.now().toISOString().slice(0, 13);
    for (let attempt = 0; attempt < 8; attempt++) {
      const c = await this.store.get('registry', `DEMOADMIT#${hour}`, 'META');
      const count = (c?.count as number | undefined) ?? 0;
      if (count >= this.limits.newSessionsPerHour) throw new AcpError('rate_limited', 'The demo is at capacity. Please try again later.', { status: 429, retryable: true });
      try {
        await this.store.put('registry', { pk: `DEMOADMIT#${hour}`, sk: 'META', count: count + 1, revision: ((c?.revision as number) ?? 0) + 1, ttl: epoch(this.now()) + 7200 }, revisionIs((c?.revision as number) ?? 0));
        return;
      } catch (e) {
        if (!(e instanceof ConditionFailedError)) throw e;
      }
    }
    throw new AcpError('rate_limited', 'The demo is busy. Please try again shortly.', { status: 429, retryable: true });
  }

  /** Claims one of a bounded number of active-workspace slots (lease = inactivity window). */
  async claimSlot(workspaceId: string): Promise<number> {
    const now = this.now();
    const lease = new Date(now.getTime() + this.limits.inactivityMinutes * 60_000).toISOString();
    for (let slot = 0; slot < this.limits.maxActiveWorkspaces; slot++) {
      const s = await this.store.get('registry', `DEMOSLOT#${slot}`, 'META');
      if (s && (s.leaseExpiresAt as string) > now.toISOString() && s.status === 'held') continue;
      try {
        await this.store.put('registry', { pk: `DEMOSLOT#${slot}`, sk: 'META', workspaceId, status: 'held', leaseExpiresAt: lease, revision: ((s?.revision as number) ?? 0) + 1 }, s ? revisionIs(s.revision as number) : notExists);
        return slot;
      } catch (e) {
        if (!(e instanceof ConditionFailedError)) throw e;
      }
    }
    throw new AcpError('rate_limited', 'The demo is at capacity (all workspaces in use). Please try again in a few minutes.', { status: 429, retryable: true });
  }

  async renewSlot(ws: WorkspaceRecord): Promise<void> {
    const s = await this.store.get('registry', `DEMOSLOT#${ws.slot}`, 'META');
    if (!s || s.workspaceId !== ws.workspaceId) return;
    const lease = new Date(this.now().getTime() + this.limits.inactivityMinutes * 60_000).toISOString();
    await this.store.put('registry', { ...s, leaseExpiresAt: lease, revision: (s.revision as number) + 1 }, revisionIs(s.revision as number)).catch(() => undefined);
  }

  async releaseSlot(ws: WorkspaceRecord): Promise<void> {
    const s = await this.store.get('registry', `DEMOSLOT#${ws.slot}`, 'META');
    if (!s || s.workspaceId !== ws.workspaceId) return;
    await this.store.put('registry', { ...s, status: 'free', revision: (s.revision as number) + 1 }, revisionIs(s.revision as number)).catch(() => undefined);
  }

  async createWorkspace(generation: number): Promise<WorkspaceRecord> {
    const workspaceId = newWorkspaceId();
    const slot = await this.claimSlot(workspaceId);
    const now = this.now();
    const ws: WorkspaceRecord = {
      workspaceId,
      generation,
      status: 'active',
      createdAt: now.toISOString(),
      absoluteExpiresAt: new Date(now.getTime() + this.limits.absoluteLifetimeMinutes * 60_000).toISOString(),
      slot,
      revision: 1,
    };
    await this.store.put('registry', { pk: `DEMOWS#${workspaceId}`, sk: 'META', ...ws, ttl: epoch(new Date(ws.absoluteExpiresAt)) + 86400 }, notExists);
    return ws;
  }

  async getWorkspace(workspaceId: string): Promise<WorkspaceRecord | undefined> {
    return (await this.store.get('registry', `DEMOWS#${workspaceId}`, 'META')) as WorkspaceRecord | undefined;
  }

  async revokeWorkspace(workspaceId: string): Promise<void> {
    const ws = await this.getWorkspace(workspaceId);
    if (!ws || ws.status === 'revoked') return;
    await this.store.put('registry', { ...(ws as unknown as Record<string, unknown>), pk: `DEMOWS#${workspaceId}`, sk: 'META', status: 'revoked', revision: ws.revision + 1 }, revisionIs(ws.revision));
    await this.releaseSlot(ws);
  }

  /** Creates a session bound to a workspace. Returns the raw token (cookie) and CSRF token. */
  async createSession(ws: WorkspaceRecord, role: DemoRole = 'ceo'): Promise<{ token: string; csrf: string; record: SessionRecord }> {
    const raw = token();
    const csrf = token(24);
    const now = this.now();
    const record: SessionRecord = {
      tokenHash: sha(raw),
      workspaceId: ws.workspaceId,
      generation: ws.generation,
      role,
      csrfHash: sha(csrf),
      createdAt: now.toISOString(),
      lastActiveAt: now.toISOString(),
      absoluteExpiresAt: ws.absoluteExpiresAt,
      revision: 1,
    };
    await this.store.put('registry', { pk: `DEMOSESSION#${record.tokenHash}`, sk: 'META', ...record, csrf, ttl: epoch(new Date(ws.absoluteExpiresAt)) + 3600 }, notExists);
    return { token: raw, csrf, record };
  }

  /**
   * Resolves a session from the cookie token and enforces expiry on every call.
   * Returns undefined for unknown, expired or revoked sessions (never the reason).
   */
  async resolve(rawToken: string | undefined): Promise<{ session: SessionRecord; workspace: WorkspaceRecord; csrf: string } | undefined> {
    if (!rawToken || !/^[A-Za-z0-9_-]{40,64}$/.test(rawToken)) return undefined;
    const item = await this.store.get('registry', `DEMOSESSION#${sha(rawToken)}`, 'META');
    if (!item) return undefined;
    const session = item as unknown as SessionRecord & { csrf: string };
    const now = this.now();
    if (session.absoluteExpiresAt <= now.toISOString()) return undefined;
    if (now.getTime() - Date.parse(session.lastActiveAt) > this.limits.inactivityMinutes * 60_000) return undefined;
    const workspace = await this.getWorkspace(session.workspaceId);
    if (!workspace || workspace.status !== 'active' || workspace.absoluteExpiresAt <= now.toISOString()) return undefined;
    // Touch at most once a minute to bound writes.
    if (now.getTime() - Date.parse(session.lastActiveAt) > 60_000) {
      await this.store.put('registry', { ...item, lastActiveAt: now.toISOString(), revision: session.revision + 1 }, revisionIs(session.revision)).catch(() => undefined);
      await this.renewSlot(workspace);
    }
    return { session, workspace, csrf: session.csrf };
  }

  verifyCsrf(session: SessionRecord, header: string | undefined): boolean {
    if (!header || header.length > 100) return false;
    const a = Buffer.from(sha(header), 'hex');
    const b = Buffer.from(session.csrfHash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async setRole(session: SessionRecord, role: string): Promise<SessionRecord> {
    if (!(DEMO_ROLES as readonly string[]).includes(role)) throw new AcpError('validation_failed', `role must be one of ${DEMO_ROLES.join(', ')}`, { status: 422 });
    const item = await this.store.get('registry', `DEMOSESSION#${session.tokenHash}`, 'META');
    if (!item) throw new AcpError('unauthenticated', 'session expired', { status: 401 });
    const next = { ...item, role, revision: (item.revision as number) + 1 };
    await this.store.put('registry', next, revisionIs(item.revision as number));
    return next as unknown as SessionRecord;
  }

  /** Rebinds a session to a new workspace (reset / start fresh). */
  async rebind(session: SessionRecord, ws: WorkspaceRecord): Promise<void> {
    const item = await this.store.get('registry', `DEMOSESSION#${session.tokenHash}`, 'META');
    if (!item) throw new AcpError('unauthenticated', 'session expired', { status: 401 });
    await this.store.put('registry', { ...item, workspaceId: ws.workspaceId, generation: ws.generation, absoluteExpiresAt: ws.absoluteExpiresAt, revision: (item.revision as number) + 1 }, revisionIs(item.revision as number));
  }

  async endSession(session: SessionRecord): Promise<void> {
    await this.store.delete('registry', `DEMOSESSION#${session.tokenHash}`, 'META').catch(() => undefined);
    await this.revokeWorkspace(session.workspaceId);
  }

  /** Per-workspace rate limit by real minute; separate budgets for ticks and other requests. */
  async rateLimit(workspaceId: string, kind: 'tick' | 'request'): Promise<void> {
    const minute = this.now().toISOString().slice(0, 16);
    const limit = kind === 'tick' ? this.limits.ticksPerMinutePerWorkspace : this.limits.requestsPerMinutePerWorkspace;
    for (let attempt = 0; attempt < 6; attempt++) {
      const c = await this.store.get('registry', `DEMORATE#${workspaceId}#${minute}`, kind);
      const n = (c?.n as number | undefined) ?? 0;
      if (n >= limit) throw new AcpError('rate_limited', kind === 'tick' ? 'Simulation is advancing as fast as allowed.' : 'Too many requests; slow down.', { status: 429, retryable: true });
      try {
        await this.store.put('registry', { pk: `DEMORATE#${workspaceId}#${minute}`, sk: kind, n: n + 1, revision: ((c?.revision as number) ?? 0) + 1, ttl: epoch(this.now()) + 300 }, revisionIs((c?.revision as number) ?? 0));
        return;
      } catch (e) {
        if (!(e instanceof ConditionFailedError)) throw e;
      }
    }
  }
}
