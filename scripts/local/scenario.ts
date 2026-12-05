// SPDX-License-Identifier: Apache-2.0
// Ready-made situations for the local server and for tests, all reached through the public API or the same
// services the product uses: a workspace with colleagues in it, a use case taken to live, and the made-up
// organisation from the demo content.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BuiltinRole, Currency, UseCaseCardInput } from '@acp/contracts';
import { workspaceService } from '@acp/core';
import { buildBaseline, cloneBaseline, loadDemoContent, simulatedConnection, type DemoContent } from '@acp/demo';
import { DEMO_CONTENT_DIR, REPO_ROOT, type Harness } from './harness';

export function expectStatus<T>(r: { status: number; body: T; text: string }, status: number | number[], label: string): T {
  const ok = Array.isArray(status) ? status.includes(r.status) : r.status === status;
  if (!ok) throw new Error(`${label}: expected ${String(status)} got ${r.status}: ${r.text.slice(0, 600)}`);
  return r.body;
}

/** The version and commit this checkout is at, for the demo's "about" line. */
export function releaseInfo(): { version: string; sourceCommit: string | null } {
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
  try {
    return { version, sourceCommit: execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null };
  } catch {
    return { version, sourceCommit: null };
  }
}

/** Creates a workspace through the API. The person who creates it starts with every role except owner. */
export async function createWorkspace(h: Harness, founder: string, name = 'Example Organisation', currency: Currency = 'USD'): Promise<string> {
  const created = expectStatus(await h.as(founder).post('/api/v1/workspaces', { name, currency }), 201, 'create workspace') as { data: { workspaceId: string } };
  return created.data.workspaceId;
}

/** An administrator invites someone and they accept, both through the API. */
export async function joinWorkspace(h: Harness, workspaceId: string, admin: string, userId: string, roles: BuiltinRole[]): Promise<void> {
  const person = h.people.find((p) => p.userId === userId);
  if (!person) throw new Error(`unknown local person ${userId}`);
  const invited = expectStatus(await h.as(admin, workspaceId).post('/api/v1/invitations', { email: person.email, roles }), 201, 'invite') as { data: { invitationId: string } };
  expectStatus(await h.as(userId).post(`/api/v1/invitations/${invited.data.invitationId}/accept`), 200, 'accept invitation');
}

/** A complete, low-risk card for tests. The business unit is the one every new workspace starts with. */
export const sampleCard = (overrides: Partial<UseCaseCardInput> = {}): Omit<UseCaseCardInput, 'id'> & { id?: string } => ({
  name: 'Meeting notes assistant',
  type: 'assistant',
  provider: 'Example vendor',
  product: 'Example Notes',
  businessUnitId: 'whole-organisation',
  ownerName: 'Sam Rivera',
  ownerEmail: 'sam@example.org',
  risk: 'low',
  purpose: 'Summarise internal meetings and list the actions agreed.',
  usedBy: 'Project teams',
  dataCategories: ['internal'],
  ...overrides,
});

/**
 * Takes a use case from idea to live through the API: `requester` registers it and asks for approval,
 * `approver` (who must hold the roles the rules ask for, and be someone else) assesses, signs and marks it live.
 */
export async function registerLiveUseCase(h: Harness, opts: { workspaceId: string; requester: string; approver: string; card?: Partial<UseCaseCardInput> }): Promise<string> {
  const requester = h.as(opts.requester, opts.workspaceId);
  const approver = h.as(opts.approver, opts.workspaceId);
  const registered = expectStatus(await requester.post('/api/v1/use-cases', { card: sampleCard(opts.card) }), 201, 'register use case') as { data: { useCaseId: string } };
  const id = registered.data.useCaseId;
  expectStatus(await approver.post(`/api/v1/use-cases/${id}/assess`), 200, 'assess');
  const request = expectStatus(await requester.post(`/api/v1/use-cases/${id}/approvals`, {}), 201, 'ask for approval') as { data: { approvalId: string } };
  expectStatus(await approver.post(`/api/v1/approvals/${request.data.approvalId}/decide`, { decision: 'approve' }), 200, 'sign off');
  expectStatus(await approver.post(`/api/v1/use-cases/${id}/go-live`), 200, 'go live');
  return id;
}

let demoContent: DemoContent | undefined;
export const wattlebrookContent = (): DemoContent => (demoContent ??= loadDemoContent(DEMO_CONTENT_DIR));

/**
 * Adds the made-up organisation from the demo content, Wattlebrook Veterinary Group, as a ready-made workspace: its people
 * can sign in, and its register, approvals, monthly figures and benefits are the ones the interactive demo
 * starts with (every figure labelled synthetic). Then gives the blank test people something to do with it:
 * Sam has an invitation waiting, and Jordan belongs to it and to a second workspace, to try switching.
 */
export async function seedWattlebrook(h: Harness): Promise<{ workspaceId: string; secondWorkspaceId: string }> {
  const content = wattlebrookContent();
  const baseline = await buildBaseline(content, releaseInfo(), h.root.clock.now());
  await cloneBaseline(baseline, h.root);
  // The made-up organisation comes with a simulated AWS account (labelled as such wherever it shows). Without
  // this connection its entries would fall back to "declared" and the link would not be shown.
  const simulated = simulatedConnection(h.root.store, content.awsAgents);
  if (simulated) h.root.agents = simulated;
  for (const p of content.people) h.addPerson({ userId: p.userId, displayName: p.displayName, email: p.email, emailVerified: true, title: p.title, note: `Wattlebrook Veterinary Group: ${p.roles.join(', ')}` });
  const workspaceId = baseline.workspaceId;
  const admin = content.people.find((p) => p.userId === content.seed.workspace.founder)!;
  const actor = { userId: admin.userId, email: admin.email };
  const known = new Set(h.people.map((p) => p.userId));
  let secondWorkspaceId = '';
  const describe = (userId: string, note: string) => h.addPerson({ ...h.people.find((p) => p.userId === userId)!, note });
  if (known.has('sam')) {
    await workspaceService.createInvitation(h.root, workspaceId, { email: 'sam@example.org', roles: ['owner'] }, actor);
    describe('sam', 'No workspace yet: an invitation to Wattlebrook Veterinary Group is waiting.');
  }
  if (known.has('jordan')) {
    describe('jordan', 'Two workspaces: Wattlebrook Veterinary Group (cfo) and Harbour Dental Group (set it up).');
    const invitation = await workspaceService.createInvitation(h.root, workspaceId, { email: 'jordan@example.org', roles: ['cfo'] }, actor);
    await workspaceService.acceptInvitation(h.root, invitation.invitationId, { userId: 'jordan', claims: h.claimsFor('jordan')! });
    secondWorkspaceId = await createWorkspace(h, 'jordan', 'Harbour Dental Group', 'NZD');
  }
  return { workspaceId, secondWorkspaceId };
}
