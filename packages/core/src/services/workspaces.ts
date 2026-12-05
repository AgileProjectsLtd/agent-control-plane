// SPDX-License-Identifier: Apache-2.0
// Workspaces, the people in them and the invitations to join. These records live in the shared (unscoped)
// registry table under keys that never start with `WS#`, so nothing running inside a workspace can reach them.
// An installation holds one workspace (its organisation); the demo and the tests keep many side by side.
import { randomBytes } from 'node:crypto';
import {
  BUILTIN_ROLES,
  CURRENCIES,
  EMAIL_REGEX,
  FOUNDER_ROLES,
  LIMITS,
  SETUP_STEPS,
  WORKSPACE_ID_REGEX,
  type BuiltinRole,
  type Currency,
  type Invitation,
  type InvitationCreated,
  type InvitationView,
  type Member,
  type SetupStep,
  type WorkspaceExport,
  type WorkspaceSummary,
  type WorkspaceView,
} from '@acp/contracts';
import type { AccountOutcome, AppContext } from '../ports';
import type { WorkspaceBinding } from '../http';
import { userIdOf, type VerifiedClaims } from '../rbac';
import { AcpError, ConditionFailedError, conflict, contention, forbidden, invalid, notFound } from '../errors';
import { isoNow, prefixedId } from '../ids';
import { TABLES, conditionHeld, deleteAll, notExists, orConflict, queryAll, retryOnConflict, revisionIs, type Item, type TransactOp } from '../store';
import { ScopedBlobStore, ScopedTableStore, blobScopePrefix, scopePrefix } from '../scope';
import { audit } from './audit';
import * as settingsService from './settings';
import * as configService from './config';
import * as registryService from './registry';
import * as activityService from './activity';
import * as benefitService from './benefits';
import * as approvalService from './approvals';

export type WorkspaceStatus = 'active' | 'suspended' | 'deleting' | 'deleted';

export interface WorkspaceRecord {
  workspaceId: string;
  /** Empty once the workspace is deleted: the tombstone keeps no name. */
  name: string;
  status: WorkspaceStatus;
  /** Part of the storage scope. Always 1 today; a restore into fresh storage would raise it. */
  generation: number;
  createdAt: string;
  createdBy: string;
  revision: number;
  suspendedReason?: string;
  deletionRequestedAt?: string;
  deletionRequestedBy?: 'member' | 'operator';
  deletionReason?: string;
  deletedAt?: string;
}

/** The signed-in person, as the router knows them. */
export interface Account {
  userId: string;
  claims: VerifiedClaims;
}
/** Who made a change to a workspace's people. */
export interface Actor {
  userId: string;
  email?: string;
}

type MemberItem = Item & Member & { workspaceId: string; revision: number };
type InvitationItem = Item & Invitation & { workspaceId: string; revision: number };

const wsPk = (workspaceId: string) => `WORKSPACE#${workspaceId}`;
const memberSk = (userId: string) => `MEMBER#${userId}`;
const inviteSk = (invitationId: string) => `INVITE#${invitationId}`;
const DAY_MS = 86_400_000;
/** Closed invitations are kept this long as a record, then dropped when the next one is sent. */
const CLOSED_INVITATION_DAYS = 90;

const wsItem = (r: WorkspaceRecord): Item => ({ pk: wsPk(r.workspaceId), sk: 'META', gsi1pk: `WORKSPACES#${r.status}`, gsi1sk: `${r.createdAt}#${r.workspaceId}`, ...r });
const strip = <T>(item: Item): T => {
  const { pk: _pk, sk: _sk, gsi1pk: _a, gsi1sk: _b, ...rest } = item;
  return rest as T;
};
const toMember = (i: MemberItem): Member => {
  const { workspaceId: _w, revision: _r, ...m } = strip<Member & { workspaceId: string; revision: number }>(i);
  return m;
};
const toInvitation = (i: InvitationItem): Invitation => {
  const { workspaceId: _w, revision: _r, ...inv } = strip<Invitation & { workspaceId: string; revision: number }>(i);
  return inv;
};
const memberItem = (workspaceId: string, m: Member, revision: number): MemberItem => ({
  pk: wsPk(workspaceId),
  sk: memberSk(m.userId),
  gsi1pk: `USER#${m.userId}`,
  gsi1sk: wsPk(workspaceId),
  workspaceId,
  ...m,
  revision,
});
const invitationItem = (workspaceId: string, inv: Invitation, revision: number): InvitationItem => ({
  pk: wsPk(workspaceId),
  sk: inviteSk(inv.invitationId),
  gsi1pk: `INVITE#${inv.email}`,
  gsi1sk: `${workspaceId}#${inv.invitationId}`,
  workspaceId,
  ...inv,
  revision,
});
const isOpen = (inv: Invitation, now: string) => inv.status === 'pending' && inv.expiresAt > now;

// ---------------- input checks ----------------

const hasControlChars = (s: string) => [...s].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);

function cleanName(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (name.length < 1 || name.length > 100 || hasControlChars(name)) throw invalid('name must be 1-100 characters');
  return name;
}

function cleanRoles(v: unknown): BuiltinRole[] {
  if (!Array.isArray(v) || v.length === 0 || v.some((r) => !BUILTIN_ROLES.includes(r as BuiltinRole))) {
    throw invalid(`roles must be one or more of: ${BUILTIN_ROLES.join(', ')}`);
  }
  return BUILTIN_ROLES.filter((r) => v.includes(r));
}

function cleanEmail(v: unknown): string {
  const email = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (email.length > 254 || !EMAIL_REGEX.test(email)) throw invalid('a valid email address is required');
  return email;
}

function newWorkspaceId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  while (id.length < 24) for (const b of randomBytes(32)) if (b < 252 && id.length < 24) id += alphabet[b % 36];
  return id;
}

/**
 * The address the sign-in service has verified for this person, lower-cased. The sign-in service is the only
 * source when there is one; token claims are trusted for it only where there is none (local server and tests).
 */
export async function verifiedEmail(root: AppContext, claims: VerifiedClaims): Promise<string | undefined> {
  if (!root.directory) return claims.email ? claims.email.trim().toLowerCase() : undefined;
  const user = await root.directory.getUser(userIdOf(claims));
  if (!user || !user.enabled || !user.emailVerified || !user.email) return undefined;
  return user.email.trim().toLowerCase();
}

// ---------------- one organisation per installation ----------------
// A root record names the workspace that is the installation's organisation. Its key cannot collide with a
// workspace's own keys (`WS#...`) or with the workspace records (`WORKSPACE#...`).

const ORGANISATION_CLAIM = { pk: 'INSTALLATION', sk: 'ORGANISATION' } as const;
const NOT_THE_INSTALLER = 'only the administrator named when this was installed can set the organisation up; ask an administrator to invite you';
const ALREADY_SET_UP = 'this installation already has its organisation; ask one of its administrators to invite you';

/** The installation's rule, with the administrator's address lower-cased; undefined where many workspaces are kept (demo, tests). */
function singleOrganisation(root: AppContext): { adminEmail: string } | undefined {
  const single = root.installation.singleOrganisation;
  return single ? { adminEmail: single.adminEmail.trim().toLowerCase() } : undefined;
}

async function readClaim(root: AppContext): Promise<{ claimed?: { workspaceId: string; revision: number }; organisation?: WorkspaceRecord }> {
  const item = await root.store.get('registry', ORGANISATION_CLAIM.pk, ORGANISATION_CLAIM.sk);
  if (!item) return {};
  const claimed = { workspaceId: String(item.workspaceId), revision: Number(item.revision) };
  const ws = await getWorkspace(root, claimed.workspaceId);
  // A deleted organisation no longer holds the claim: the administrator named at install may start again.
  return { claimed, organisation: ws && (ws.status === 'active' || ws.status === 'suspended') ? ws : undefined };
}

/** The installation's organisation, if it has been set up and not deleted. */
export async function organisationOf(root: AppContext): Promise<WorkspaceRecord | undefined> {
  return (await readClaim(root)).organisation;
}

/** Whether the person with this verified address may set an organisation up now. */
export async function canCreateWorkspace(root: AppContext, email: string | undefined): Promise<boolean> {
  if (root.installation.demo) return false;
  const single = singleOrganisation(root);
  // Where many workspaces are kept (local harness, tests) anyone may try; an unverified address is refused on the attempt.
  if (!single) return true;
  return email === single.adminEmail && !(await organisationOf(root));
}

// ---------------- workspaces ----------------

export async function getWorkspace(root: AppContext, workspaceId: string): Promise<WorkspaceRecord | undefined> {
  if (!WORKSPACE_ID_REGEX.test(workspaceId)) return undefined;
  const item = await root.store.get('registry', wsPk(workspaceId), 'META');
  return item ? strip<WorkspaceRecord>(item) : undefined;
}

/** The context a workspace's own work runs in: the same services over storage narrowed to that workspace. */
export function workspaceContext(root: AppContext, ws: Pick<WorkspaceRecord, 'workspaceId' | 'name' | 'generation'>): WorkspaceBinding['ctx'] {
  const prefix = scopePrefix(ws.workspaceId, ws.generation);
  return {
    store: new ScopedTableStore(root.store, prefix),
    blobs: new ScopedBlobStore(root.blobs, prefix),
    clock: root.clock,
    log: root.log,
    installation: root.installation,
    // A connection to a provider is not data: it is the same one whichever workspace asks.
    ...(root.agents ? { agents: root.agents } : {}),
    workspace: { workspaceId: ws.workspaceId, name: ws.name },
  };
}

export async function getMembership(root: AppContext, workspaceId: string, userId: string): Promise<Member | undefined> {
  const item = await root.store.get('registry', wsPk(workspaceId), memberSk(userId));
  return item ? toMember(item as MemberItem) : undefined;
}

/** Every workspace record the person is a member of, whatever its status. The index finds them; the base records decide. */
export async function membershipsOf(root: AppContext, userId: string): Promise<Array<{ workspace: WorkspaceRecord; member: Member }>> {
  const found = await queryAll(root.store, 'registry', { index: 'gsi1', pk: `USER#${userId}` }, 200);
  const out: Array<{ workspace: WorkspaceRecord; member: Member }> = [];
  for (const f of found) {
    const workspaceId = String(f.workspaceId);
    const [member, workspace] = await Promise.all([getMembership(root, workspaceId, userId), getWorkspace(root, workspaceId)]);
    if (member && workspace) out.push({ workspace, member });
  }
  return out;
}

/** The active workspaces the person belongs to. */
export async function workspacesFor(root: AppContext, userId: string): Promise<WorkspaceSummary[]> {
  return (await membershipsOf(root, userId))
    .filter((m) => m.workspace.status === 'active')
    .map((m) => ({ workspaceId: m.workspace.workspaceId, name: m.workspace.name, roles: m.member.roles }));
}

/**
 * Creates a workspace with its founder as the first member. Settings are seeded before the record exists: until
 * the record is written nothing can reach the new scope, so a failure part-way leaves no half-made workspace.
 * What was seeded is cleared at once where this function may delete it, and by housekeeping where it may not.
 */
export async function createWorkspace(root: AppContext, input: { name?: unknown; currency?: unknown }, user: Account): Promise<{ workspace: WorkspaceRecord; member: Member }> {
  const name = cleanName(input.name);
  if (!CURRENCIES.includes(input.currency as Currency)) throw invalid(`currency must be one of: ${CURRENCIES.join(', ')}`);
  const currency = input.currency as Currency;
  const email = await verifiedEmail(root, user.claims);
  if (!email) throw forbidden('verify your email address before creating a workspace');
  const now = isoNow(root.clock);
  const workspace: WorkspaceRecord = { workspaceId: newWorkspaceId(), name, status: 'active', generation: 1, createdAt: now, createdBy: user.userId, revision: 1 };
  const single = singleOrganisation(root);
  // An installation's one organisation is claimed in the same transaction that creates it, so two attempts made
  // at the same moment cannot both succeed.
  let claim: TransactOp | undefined;
  if (single) {
    if (email !== single.adminEmail) throw forbidden(NOT_THE_INSTALLER);
    const { claimed, organisation } = await readClaim(root);
    if (organisation) throw conflict(ALREADY_SET_UP);
    claim = { type: 'put', table: 'registry', item: { ...ORGANISATION_CLAIM, workspaceId: workspace.workspaceId, revision: (claimed?.revision ?? 0) + 1 }, condition: revisionIs(claimed?.revision ?? 0) };
  } else {
    const mine = await membershipsOf(root, user.userId);
    const counted = mine.filter((m) => (m.workspace.status === 'active' || m.workspace.status === 'suspended') && (m.workspace.createdBy === user.userId || m.member.roles.includes('administrator')));
    if (counted.length >= LIMITS.workspacesPerUser) throw conflict(`you can create or administer at most ${LIMITS.workspacesPerUser} workspaces`);
  }

  const member: Member = { userId: user.userId, email, roles: [...FOUNDER_ROLES], addedAt: now, addedBy: user.userId };
  const wsCtx = workspaceContext(root, workspace);
  try {
    await settingsService.seedWorkspace(wsCtx, { name, currency }, user.userId);
    await root.store.transact([
      ...(claim ? [claim] : []),
      { type: 'put', table: 'registry', item: wsItem(workspace), condition: notExists },
      { type: 'put', table: 'registry', item: memberItem(workspace.workspaceId, member, 1), condition: notExists },
    ]);
  } catch (e) {
    // Clear what was seeded, unless the record turns out to exist after all (a write that failed only in the reply).
    const exists = await getWorkspace(root, workspace.workspaceId).catch(() => workspace);
    if (!exists) {
      const cleared = await purgeScope(root, workspace).then(
        (r) => r.clean,
        () => false,
      );
      // The API function may not delete outside the registry table. What it could not clear is left under a record
      // marked for deletion, with no name and no people, so that housekeeping removes it.
      if (!cleared) {
        const marker: WorkspaceRecord = { ...workspace, name: '', createdBy: '', status: 'deleting', deletionRequestedAt: now, deletionRequestedBy: 'operator', deletionReason: 'creation did not complete' };
        await root.store.put('registry', wsItem(marker), notExists).catch(() => root.log.error('a failed workspace creation could not be marked for clearing', { workspaceId: workspace.workspaceId }));
      }
      // Someone else's attempt claimed the installation's organisation between the check and the write.
      if (claim && e instanceof ConditionFailedError) throw conflict(ALREADY_SET_UP);
    }
    throw e;
  }
  await audit(wsCtx, { actor: { type: 'human', id: user.userId }, action: 'workspace.create', target: { type: 'workspace', id: workspace.workspaceId }, outcome: 'success' });
  return { workspace, member };
}

/** Keeps the name on the workspace record in step with the organisation name. */
export async function renameWorkspace(root: AppContext, workspaceId: string, name: unknown): Promise<WorkspaceRecord> {
  const next = cleanName(name);
  return changeWorkspace(root, workspaceId, (ws) => {
    if (ws.status !== 'active') throw notFound('workspace');
    return ws.name === next ? null : { ...ws, name: next };
  });
}

async function changeWorkspace(root: AppContext, workspaceId: string, apply: (ws: WorkspaceRecord) => WorkspaceRecord | null): Promise<WorkspaceRecord> {
  return retryOnConflict(
    async () => {
      const ws = await getWorkspace(root, workspaceId);
      if (!ws) throw notFound('workspace');
      const next = apply(ws);
      if (!next) return ws;
      next.revision = ws.revision + 1;
      await root.store.put('registry', wsItem(next), revisionIs(ws.revision));
      return next;
    },
    { attempts: 5, exhausted: () => contention('the workspace was changed at the same time; try again') },
  );
}

// ---------------- people ----------------

interface People {
  ws: WorkspaceRecord;
  members: MemberItem[];
  invitations: InvitationItem[];
  now: string;
}

async function loadPeople(root: AppContext, workspaceId: string): Promise<Pick<People, 'members' | 'invitations'>> {
  const items = await queryAll(root.store, 'registry', { pk: wsPk(workspaceId) }, 5000);
  return {
    members: items.filter((i) => i.sk.startsWith('MEMBER#')) as MemberItem[],
    invitations: items.filter((i) => i.sk.startsWith('INVITE#')) as InvitationItem[],
  };
}

/**
 * Every change to who belongs to a workspace commits together with a bump of the workspace record. Two changes
 * made at the same time therefore cannot both pass a check (last administrator, caps, duplicate invitation)
 * that was made on a list the other has since changed: one commits, the other re-reads and decides again.
 */
async function changePeople<T>(root: AppContext, workspaceId: string, plan: (people: People) => { ops: TransactOp[]; result: T }): Promise<T> {
  return retryOnConflict(
    async () => {
      const ws = await getWorkspace(root, workspaceId);
      if (!ws || ws.status !== 'active') throw notFound('workspace');
      const { ops, result } = plan({ ws, ...(await loadPeople(root, workspaceId)), now: isoNow(root.clock) });
      if (ops.length === 0) return result;
      await root.store.transact([{ type: 'put', table: 'registry', item: wsItem({ ...ws, revision: ws.revision + 1 }), condition: revisionIs(ws.revision) }, ...ops]);
      return result;
    },
    { attempts: 5, exhausted: () => contention('the workspace was changed at the same time; try again') },
  );
}

const putOp = (item: Item & { revision: number }, expected: number): TransactOp => ({ type: 'put', table: 'registry', item, condition: revisionIs(expected) });
const auditPeople = (root: AppContext, ws: WorkspaceRecord, actorId: string, action: string, target: { type: string; id: string }, details?: Record<string, string>) =>
  audit(workspaceContext(root, ws), { actor: { type: 'human', id: actorId }, action, target, outcome: 'success', details });

export async function listMembers(root: AppContext, workspaceId: string): Promise<Member[]> {
  const items = await queryAll(root.store, 'registry', { pk: wsPk(workspaceId), skPrefix: 'MEMBER#' }, 1000);
  return (items as MemberItem[]).map(toMember).sort((a, b) => a.email.localeCompare(b.email));
}

const LAST_ADMIN = 'a workspace must keep at least one administrator';
/** Who the audit trail names for a change made from the AWS account rather than by a signed-in member. */
export const AWS_ADMINISTRATOR = 'aws-administrator';
const isAdmin = (m: Member) => m.roles.includes('administrator');

export async function setMemberRoles(root: AppContext, workspaceId: string, userId: string, roles: unknown, actor: Actor): Promise<Member> {
  const next = cleanRoles(roles);
  const { ws, member, changed } = await changePeople(root, workspaceId, ({ ws, members }) => {
    const target = members.find((m) => m.userId === userId);
    if (!target) throw notFound('member');
    if (BUILTIN_ROLES.filter((r) => target.roles.includes(r)).join() === next.join()) return { ops: [], result: { ws, member: toMember(target), changed: false } };
    if (isAdmin(target) && !next.includes('administrator') && !members.some((m) => m.userId !== userId && isAdmin(m))) throw conflict(LAST_ADMIN);
    const item = { ...target, roles: next, revision: target.revision + 1 };
    return { ops: [putOp(item, target.revision)], result: { ws, member: toMember(item), changed: true } };
  });
  if (changed) await auditPeople(root, ws, actor.userId, 'member.roles', { type: 'member', id: userId }, { roles: next.join(',') });
  return member;
}

export async function removeMember(root: AppContext, workspaceId: string, userId: string, actor: Actor): Promise<void> {
  const record = await changePeople(root, workspaceId, ({ ws, members }) => {
    const target = members.find((m) => m.userId === userId);
    if (!target) throw notFound('member');
    if (isAdmin(target) && !members.some((m) => m.userId !== userId && isAdmin(m))) throw conflict(LAST_ADMIN);
    return { ops: [{ type: 'delete', table: 'registry', pk: target.pk, sk: target.sk, condition: revisionIs(target.revision) }], result: ws };
  });
  await auditPeople(root, record, actor.userId, 'member.remove', { type: 'member', id: userId });
}

// ---------------- invitations ----------------
// Nobody can make their own account. In an installation, inviting someone also asks the sign-in service for an
// account at that address; it emails them a temporary password. Only an administrator can cause that email, and
// the invitation is waiting when they sign in. Where many workspaces are kept (demo, tests) nothing is emailed.

export async function listInvitations(root: AppContext, workspaceId: string): Promise<Invitation[]> {
  const items = await queryAll(root.store, 'registry', { pk: wsPk(workspaceId), skPrefix: 'INVITE#' }, 1000);
  return (items as InvitationItem[]).map(toInvitation).sort((a, b) => b.invitedAt.localeCompare(a.invitedAt) || a.email.localeCompare(b.email));
}

export async function createInvitation(root: AppContext, workspaceId: string, input: { email?: unknown; roles?: unknown }, actor: Actor): Promise<InvitationCreated> {
  const email = cleanEmail(input.email);
  const roles = cleanRoles(input.roles);
  const { ws, invitation } = await changePeople(root, workspaceId, ({ ws, members, invitations, now }) => {
    if (members.some((m) => m.email === email)) throw conflict('this person is already a member');
    const open = invitations.filter((i) => isOpen(i, now));
    if (open.some((i) => i.email === email)) throw conflict('an invitation for this address is already waiting');
    if (open.length >= LIMITS.pendingInvitationsPerWorkspace) throw conflict(`a workspace can have at most ${LIMITS.pendingInvitationsPerWorkspace} invitations waiting`);
    if (members.length >= LIMITS.membersPerWorkspace) throw conflict(`a workspace can have at most ${LIMITS.membersPerWorkspace} members`);
    const at = new Date(now).getTime();
    const inv: Invitation = { invitationId: prefixedId('inv', at), email, roles, invitedBy: actor.email ?? actor.userId, invitedAt: now, expiresAt: new Date(at + LIMITS.invitationDays * DAY_MS).toISOString(), status: 'pending' };
    const stale = new Date(at - CLOSED_INVITATION_DAYS * DAY_MS).toISOString();
    const drop = invitations.filter((i) => !isOpen(i, now) && i.expiresAt < stale).slice(0, 20);
    return {
      ops: [{ type: 'put', table: 'registry', item: invitationItem(workspaceId, inv, 1), condition: notExists }, ...drop.map((i): TransactOp => ({ type: 'delete', table: 'registry', pk: i.pk, sk: i.sk }))],
      result: { ws, invitation: inv },
    };
  });
  let account: AccountOutcome | undefined;
  if (root.directory && singleOrganisation(root)) {
    try {
      account = await root.directory.ensureAccount(email);
    } catch {
      // No account, so the invitation could never be taken up: remove it and say so, rather than leave it waiting.
      root.log.error('the sign-in service could not make an account for an invitation', { invitationId: invitation.invitationId });
      await changePeople(root, workspaceId, ({ invitations }) => {
        const made = invitations.find((i) => i.invitationId === invitation.invitationId);
        return { ops: made ? [{ type: 'delete', table: 'registry', pk: made.pk, sk: made.sk }] : [], result: undefined };
      }).catch(() => root.log.error('an invitation that could not be emailed is still recorded', { invitationId: invitation.invitationId }));
      throw new AcpError('dependency_unavailable', 'the invitation could not be emailed, so it was not recorded; try again');
    }
  }
  await auditPeople(root, ws, actor.userId, 'invitation.create', { type: 'invitation', id: invitation.invitationId }, { email, roles: roles.join(',') });
  return account ? { ...invitation, account } : invitation;
}

/** What `inviteAdministrator` did. `outcome` says where the person now stands. */
export interface AdministratorInvite {
  email: string;
  account: AccountOutcome;
  /** `awaiting-setup`: they can sign in and set the organisation up. Otherwise how they became, or already were, an administrator. */
  outcome: 'awaiting-setup' | 'invited' | 'made-administrator' | 'already-administrator';
}

/**
 * For whoever administers the AWS account: gives `email` a sign-in account and, once the organisation exists,
 * makes that person one of its administrators (an invitation if they are not a member yet). This is how the
 * administrator named at install gets their account, and how access is recovered when no administrator is left.
 * It is written to the organisation's audit trail as done from the AWS account.
 */
export async function inviteAdministrator(root: AppContext, input: unknown): Promise<AdministratorInvite> {
  const single = singleOrganisation(root);
  if (!single || !root.directory) throw invalid('only an installation with a sign-in service has an administrator to invite');
  const email = cleanEmail(input);
  const ws = await organisationOf(root);
  if (!ws) {
    if (email !== single.adminEmail) throw conflict('the organisation has not been set up yet, and only the administrator named at install can do that; to name someone else, install again with their address');
    return { email, account: await root.directory.ensureAccount(email), outcome: 'awaiting-setup' };
  }
  if (ws.status !== 'active') throw conflict(`the organisation is ${ws.status}`);
  // The account first: if the sign-in service fails nothing has changed, and running this again is harmless.
  const account = await root.directory.ensureAccount(email);
  const done = await changePeople(root, ws.workspaceId, ({ members, invitations, now }): { ops: TransactOp[]; result: { outcome: AdministratorInvite['outcome']; unchanged?: boolean; target: { type: string; id: string } } } => {
    const member = members.find((m) => m.email === email);
    if (member) {
      const target = { type: 'member', id: member.userId };
      if (isAdmin(member)) return { ops: [], result: { outcome: 'already-administrator', unchanged: true, target } };
      const roles = BUILTIN_ROLES.filter((r) => r === 'administrator' || member.roles.includes(r));
      return { ops: [putOp({ ...member, roles, revision: member.revision + 1 }, member.revision)], result: { outcome: 'made-administrator', target } };
    }
    const open = invitations.filter((i) => isOpen(i, now) && i.email === email);
    const waiting = open.find((i) => i.roles.includes('administrator'));
    if (waiting) return { ops: [], result: { outcome: 'invited', unchanged: true, target: { type: 'invitation', id: waiting.invitationId } } };
    const at = new Date(now).getTime();
    const inv: Invitation = { invitationId: prefixedId('inv', at), email, roles: ['administrator'], invitedBy: AWS_ADMINISTRATOR, invitedAt: now, expiresAt: new Date(at + LIMITS.invitationDays * DAY_MS).toISOString(), status: 'pending' };
    return {
      // An invitation without the administrator role is replaced, so one address never has two waiting.
      ops: [...open.map((i) => putOp({ ...i, status: 'revoked' as const, revision: i.revision + 1 }, i.revision)), { type: 'put', table: 'registry', item: invitationItem(ws.workspaceId, inv, 1), condition: notExists }],
      result: { outcome: 'invited', target: { type: 'invitation', id: inv.invitationId } },
    };
  });
  if (!done.unchanged) {
    await audit(workspaceContext(root, ws), { actor: { type: 'system', id: AWS_ADMINISTRATOR }, action: done.outcome === 'invited' ? 'administrator.invite' : 'administrator.grant', target: done.target, outcome: 'success', details: { email } });
  }
  return { email, account, outcome: done.outcome };
}

export async function revokeInvitation(root: AppContext, workspaceId: string, invitationId: string, actor: Actor): Promise<Invitation> {
  const { ws, invitation } = await changePeople(root, workspaceId, ({ ws, invitations }) => {
    const inv = invitations.find((i) => i.invitationId === invitationId);
    if (!inv) throw notFound('invitation');
    if (inv.status !== 'pending') throw conflict('this invitation is no longer open');
    const item: InvitationItem = { ...inv, status: 'revoked', revision: inv.revision + 1 };
    return { ops: [putOp(item, inv.revision)], result: { ws, invitation: toInvitation(item) } };
  });
  await auditPeople(root, ws, actor.userId, 'invitation.revoke', { type: 'invitation', id: invitationId });
  return invitation;
}

/** Invitations addressed to `email`, whatever their state. The index finds them; the base records decide. */
async function invitationsTo(root: AppContext, email: string): Promise<InvitationItem[]> {
  const found = await queryAll(root.store, 'registry', { index: 'gsi1', pk: `INVITE#${email}` }, 200);
  const out: InvitationItem[] = [];
  for (const f of found) {
    const item = (await root.store.get('registry', f.pk, f.sk)) as InvitationItem | undefined;
    if (item && item.email === email) out.push(item);
  }
  return out;
}

/** Open invitations waiting for a verified address, in active workspaces. */
export async function invitationsFor(root: AppContext, email: string): Promise<InvitationView[]> {
  const address = email.trim().toLowerCase();
  const now = isoNow(root.clock);
  const out: InvitationView[] = [];
  for (const item of await invitationsTo(root, address)) {
    if (!isOpen(item, now)) continue;
    const ws = await getWorkspace(root, item.workspaceId);
    if (!ws || ws.status !== 'active') continue;
    const { status: _status, ...inv } = toInvitation(item);
    out.push({ ...inv, workspaceId: ws.workspaceId, workspaceName: ws.name });
  }
  return out;
}

/**
 * Finds an invitation by id among those addressed to the caller's verified email. An invitation sent to any
 * other address is simply not found, so ids cannot be used to probe for invitations or to accept someone else's.
 */
async function ownInvitation(root: AppContext, invitationId: string, user: Account, verb: string): Promise<{ email: string; workspaceId: string }> {
  const email = await verifiedEmail(root, user.claims);
  if (!email) throw forbidden(`verify your email address before ${verb} an invitation`);
  const item = (await invitationsTo(root, email)).find((i) => i.invitationId === invitationId);
  if (!item) throw notFound('invitation');
  return { email, workspaceId: item.workspaceId };
}

const stillOpen = (inv: InvitationItem | undefined, email: string, now: string): InvitationItem => {
  if (!inv || inv.email !== email) throw notFound('invitation');
  if (inv.status !== 'pending') throw conflict('this invitation is no longer open');
  if (inv.expiresAt <= now) throw conflict('this invitation has expired; ask for a new one');
  return inv;
};

export async function acceptInvitation(root: AppContext, invitationId: string, user: Account): Promise<WorkspaceSummary> {
  const { email, workspaceId } = await ownInvitation(root, invitationId, user, 'accepting');
  const { ws, member } = await changePeople(root, workspaceId, ({ ws, members, invitations, now }) => {
    const inv = stillOpen(invitations.find((i) => i.invitationId === invitationId), email, now);
    if (members.some((m) => m.userId === user.userId)) throw conflict('you are already a member of this workspace');
    if (members.length >= LIMITS.membersPerWorkspace) throw conflict('this workspace has no room for another member');
    const member: Member = { userId: user.userId, email, roles: inv.roles, addedAt: now, addedBy: inv.invitedBy };
    return {
      ops: [
        { type: 'put', table: 'registry', item: memberItem(workspaceId, member, 1), condition: notExists },
        putOp({ ...inv, status: 'accepted', revision: inv.revision + 1 }, inv.revision),
      ],
      result: { ws, member },
    };
  });
  await auditPeople(root, ws, user.userId, 'invitation.accept', { type: 'invitation', id: invitationId }, { roles: member.roles.join(',') });
  return { workspaceId: ws.workspaceId, name: ws.name, roles: member.roles };
}

export async function declineInvitation(root: AppContext, invitationId: string, user: Account): Promise<void> {
  const { email, workspaceId } = await ownInvitation(root, invitationId, user, 'declining');
  const ws = await changePeople(root, workspaceId, ({ ws, invitations, now }) => {
    const inv = stillOpen(invitations.find((i) => i.invitationId === invitationId), email, now);
    return { ops: [putOp({ ...inv, status: 'declined', revision: inv.revision + 1 }, inv.revision)], result: ws };
  });
  await auditPeople(root, ws, user.userId, 'invitation.decline', { type: 'invitation', id: invitationId });
}

// ---------------- setup checklist ----------------

type Setup = WorkspaceView['setup'];
type ScopedContext = WorkspaceBinding['ctx'];
const stepItem = (step: SetupStep, by: string, at: string): Item => ({ pk: 'SETUP', sk: `STEP#${step}`, step, completedBy: by, completedAt: at });

/** Which of `steps` the workspace's own data shows to be done. */
async function derivedSteps(ctx: ScopedContext, root: AppContext, steps: SetupStep[]): Promise<SetupStep[]> {
  const done: SetupStep[] = [];
  if (steps.some((s) => s === 'organisation' || s === 'budget' || s === 'rules')) {
    const rev = await settingsService.settingsRevisions(ctx);
    if (rev.organisation > 1) done.push('organisation');
    if (rev.budgets > 1) done.push('budget');
    if (rev.rules > 1) done.push('rules');
  }
  if (steps.includes('first-use-case') && (await registryService.listUseCaseItems(ctx)).length > 0) done.push('first-use-case');
  if (steps.includes('invite')) {
    const { members, invitations } = await loadPeople(root, ctx.workspace.workspaceId);
    if (members.length > 1 || invitations.length > 0) done.push('invite');
  }
  return done.filter((s) => steps.includes(s));
}

/**
 * The setup checklist. A step is done when the workspace's data shows it or someone marked it. Done stays done:
 * what the data shows is written down, so a finished checklist costs one read and never reopens.
 */
export async function getSetup(ctx: ScopedContext, root: AppContext): Promise<Setup> {
  const marked = new Set((await queryAll(ctx.store, 'registry', { pk: 'SETUP', skPrefix: 'STEP#' }, 50)).map((i) => String(i.step)));
  const open = SETUP_STEPS.filter((s) => !marked.has(s));
  if (open.length > 0) {
    const now = isoNow(ctx.clock);
    for (const step of await derivedSteps(ctx, root, open)) {
      marked.add(step);
      await conditionHeld(ctx.store.put('registry', stepItem(step, 'system', now), notExists));
    }
  }
  const steps = SETUP_STEPS.map((id) => ({ id, completed: marked.has(id) }));
  return { steps, complete: steps.every((s) => s.completed) };
}

export async function completeSetupStep(ctx: ScopedContext, root: AppContext, step: string, actor: string): Promise<Setup> {
  if (!SETUP_STEPS.includes(step as SetupStep)) throw invalid(`step must be one of: ${SETUP_STEPS.join(', ')}`);
  const fresh = await conditionHeld(ctx.store.put('registry', stepItem(step as SetupStep, actor, isoNow(ctx.clock)), notExists));
  if (fresh) await audit(ctx, { actor: { type: 'human', id: actor }, action: 'setup.step', target: { type: 'setup-step', id: step }, outcome: 'success' });
  return getSetup(ctx, root);
}

// ---------------- workspace view and export ----------------

async function requireRecord(root: AppContext, ctx: ScopedContext): Promise<WorkspaceRecord> {
  const ws = await getWorkspace(root, ctx.workspace.workspaceId);
  if (!ws) throw notFound('workspace');
  return ws;
}

export async function getWorkspaceView(root: AppContext, ctx: ScopedContext): Promise<WorkspaceView> {
  const ws = await requireRecord(root, ctx);
  const [org, useCases, people, setup] = await Promise.all([
    settingsService.getOrganisation(ctx),
    registryService.listUseCaseItems(ctx),
    loadPeople(root, ws.workspaceId),
    getSetup(ctx, root),
  ]);
  const now = isoNow(root.clock);
  return {
    workspaceId: ws.workspaceId,
    name: ws.name,
    createdAt: ws.createdAt,
    organisation: org.organisation,
    organisationRevision: org.revision,
    setup,
    counts: { useCases: useCases.length, members: people.members.length, pendingInvitations: people.invitations.filter((i) => isOpen(i, now)).length },
  };
}

/** Everything the workspace holds, in one document its administrator can take away. */
export async function exportWorkspace(root: AppContext, ctx: ScopedContext): Promise<WorkspaceExport> {
  const ws = await requireRecord(root, ctx);
  const documents = (await configService.exportActive(ctx)).map(({ docId, revision, markdown }) => ({ docId, revision, markdown }));
  const items = await registryService.listUseCaseItems(ctx);
  const summaries = await registryService.summarise(ctx, items);
  const useCases: WorkspaceExport['useCases'] = [];
  for (const [i, item] of items.entries()) {
    const { markdown } = await registryService.loadCard(ctx, item.useCaseId, item.cardRevision, item.cardHash);
    useCases.push({ summary: summaries[i]!, markdown });
  }
  return {
    exportedAt: isoNow(root.clock),
    workspace: { workspaceId: ws.workspaceId, name: ws.name, createdAt: ws.createdAt },
    documents,
    useCases,
    activity: await activityService.listAllActivity(ctx),
    benefits: await benefitService.listBenefits(ctx),
    approvals: await approvalService.listApprovals(ctx),
    members: await listMembers(root, ws.workspaceId),
    invitations: await listInvitations(root, ws.workspaceId),
  };
}

// ---------------- deletion ----------------

/** Removes every member and invitation, so nobody can reach the workspace or be led to it. Safe to repeat. */
async function removePeople(root: AppContext, workspaceId: string): Promise<void> {
  const items = await queryAll(root.store, 'registry', { pk: wsPk(workspaceId) }, 10_000);
  await deleteAll(root.store, 'registry', items.filter((i) => i.sk !== 'META').map((i) => ({ pk: i.pk, sk: i.sk })));
}

async function markDeleting(root: AppContext, ws: WorkspaceRecord, by: 'member' | 'operator', reason?: string): Promise<WorkspaceRecord> {
  const next: WorkspaceRecord = { ...ws, status: 'deleting', deletionRequestedAt: isoNow(root.clock), deletionRequestedBy: by, revision: ws.revision + 1 };
  if (reason) next.deletionReason = reason;
  // The status change alone ends access (every request re-reads it); removing the people follows and is repeated by the purge.
  await orConflict(root.store.put('registry', wsItem(next), revisionIs(ws.revision)), () => contention('the workspace was changed at the same time; try again'));
  await removePeople(root, ws.workspaceId);
  root.log.info('workspace deletion requested', { workspaceId: ws.workspaceId, by });
  return next;
}

/** A workspace administrator deletes their workspace. They must type its name exactly. */
export async function requestDeletion(root: AppContext, workspaceId: string, confirmName: unknown, actor: string): Promise<WorkspaceRecord> {
  const ws = await getWorkspace(root, workspaceId);
  if (!ws || ws.status !== 'active') throw notFound('workspace');
  if (typeof confirmName !== 'string' || confirmName !== ws.name) throw invalid('type the workspace name exactly to confirm');
  // Not written to the workspace's audit trail: that trail is about to be erased with everything else.
  root.log.info('workspace deletion confirmed by a member', { workspaceId, actor });
  return markDeleting(root, ws, 'member');
}

/** Removes everything stored under one workspace scope: every table by index `ws`, then its objects. Safe to repeat. */
export async function purgeScope(root: AppContext, ws: Pick<WorkspaceRecord, 'workspaceId' | 'generation'>): Promise<{ items: number; objects: number; clean: boolean }> {
  const prefix = scopePrefix(ws.workspaceId, ws.generation);
  let items = 0;
  let clean = true;
  for (const table of TABLES) {
    let empty = false;
    // Keys are gathered before anything is deleted (a cursor must not point at a deleted item). The index can
    // trail the table, so only a look that finds nothing ends the loop; a table that never empties is left for the next run.
    for (let round = 0; round < 40 && !empty; round++) {
      const found = await queryAll(root.store, table, { index: 'ws', pk: prefix }, 5000);
      if (found.some((i) => !i.pk.startsWith(prefix))) throw new Error('refusing to purge: item outside the workspace scope');
      empty = found.length === 0;
      if (!empty) await deleteAll(root.store, table, found.map((i) => ({ pk: i.pk, sk: i.sk })));
      items += found.length;
    }
    if (!empty) clean = false;
  }
  const objects = await root.blobs.deletePrefix(blobScopePrefix(prefix));
  return { items, objects, clean };
}

export interface PurgeResult {
  /** Workspaces fully removed in this run. */
  workspaces: number;
  items: number;
  objects: number;
  /** Workspaces still waiting: inside the grace period, or not yet empty. */
  pending: number;
}

/**
 * Erases the data of workspaces marked for deletion and leaves a tombstone with no name and no people. A
 * workspace is left alone for `graceMinutes` after the request, so a request that was already running when
 * access ended cannot write after its data was removed. Stops and resumes safely at any point.
 */
export async function purgeDeleted(root: AppContext, opts: { graceMinutes?: number } = {}): Promise<PurgeResult> {
  const cutoff = new Date(root.clock.now().getTime() - (opts.graceMinutes ?? 15) * 60_000).toISOString();
  const result: PurgeResult = { workspaces: 0, items: 0, objects: 0, pending: 0 };
  for (const found of await queryAll(root.store, 'registry', { index: 'gsi1', pk: 'WORKSPACES#deleting' }, 1000)) {
    const ws = await getWorkspace(root, String(found.workspaceId));
    if (!ws || ws.status !== 'deleting') continue;
    if (!ws.deletionRequestedAt || ws.deletionRequestedAt > cutoff) {
      result.pending++;
      continue;
    }
    await removePeople(root, ws.workspaceId);
    const purged = await purgeScope(root, ws);
    result.items += purged.items;
    result.objects += purged.objects;
    if (!purged.clean) {
      result.pending++;
      continue;
    }
    const tombstone: WorkspaceRecord = {
      workspaceId: ws.workspaceId,
      name: '',
      status: 'deleted',
      generation: ws.generation,
      createdAt: ws.createdAt,
      createdBy: '',
      revision: ws.revision + 1,
      deletionRequestedAt: ws.deletionRequestedAt,
      deletionRequestedBy: ws.deletionRequestedBy,
      deletedAt: isoNow(root.clock),
    };
    if (await conditionHeld(root.store.put('registry', wsItem(tombstone), revisionIs(ws.revision)))) result.workspaces++;
    root.log.info('workspace purged', { workspaceId: ws.workspaceId, items: purged.items, objects: purged.objects });
  }
  return result;
}

// ---------------- outside the API ----------------
// Nothing below is reachable through the API. An installation uses listWorkspaces (status) and the purge; closing,
// reopening and deleting a workspace from outside are kept for the tests that prove workspaces are kept apart.

const STATUSES: WorkspaceStatus[] = ['active', 'suspended', 'deleting', 'deleted'];

export async function listWorkspaces(root: AppContext, status?: WorkspaceStatus): Promise<WorkspaceRecord[]> {
  const out: WorkspaceRecord[] = [];
  for (const s of status ? [status] : STATUSES) out.push(...(await queryAll(root.store, 'registry', { index: 'gsi1', pk: `WORKSPACES#${s}` }, 10_000)).map((i) => strip<WorkspaceRecord>(i)));
  return out;
}

const operatorAudit = (root: AppContext, ws: WorkspaceRecord, action: string, reason?: string) =>
  audit(workspaceContext(root, ws), { actor: { type: 'system', id: 'operator' }, action, target: { type: 'workspace', id: ws.workspaceId }, outcome: 'success', reason });

const cleanReason = (v: unknown): string => {
  const reason = typeof v === 'string' ? v.trim() : '';
  if (reason.length < 1 || reason.length > 500 || hasControlChars(reason)) throw invalid('reason must be 1-500 characters');
  return reason;
};

/** Closes a workspace to its members without removing anything. */
export async function suspendWorkspace(root: AppContext, workspaceId: string, reason: unknown): Promise<WorkspaceRecord> {
  const why = cleanReason(reason);
  const ws = await changeWorkspace(root, workspaceId, (w) => {
    if (w.status !== 'active') throw conflict(`workspace is ${w.status}`);
    return { ...w, status: 'suspended', suspendedReason: why };
  });
  await operatorAudit(root, ws, 'workspace.suspend', why);
  return ws;
}

export async function restoreWorkspace(root: AppContext, workspaceId: string): Promise<WorkspaceRecord> {
  const ws = await changeWorkspace(root, workspaceId, (w) => {
    if (w.status !== 'suspended') throw conflict(`workspace is ${w.status}`);
    const { suspendedReason: _reason, ...rest } = w;
    return { ...rest, status: 'active' };
  });
  await operatorAudit(root, ws, 'workspace.restore');
  return ws;
}

/** Deletes a workspace (active or suspended) from outside it. The purge removes its data. */
export async function operatorDelete(root: AppContext, workspaceId: string, reason: unknown): Promise<WorkspaceRecord> {
  const why = cleanReason(reason);
  const ws = await getWorkspace(root, workspaceId);
  if (!ws) throw notFound('workspace');
  if (ws.status !== 'active' && ws.status !== 'suspended') throw conflict(`workspace is ${ws.status}`);
  return markDeleting(root, ws, 'operator', why);
}
