// SPDX-License-Identifier: Apache-2.0
// Route handlers for the account (who am I, my workspaces, my invitations) and for a workspace's own
// administration (its people, setup checklist, export and deletion).
import type { MeResponse, Permission, WorkspaceSummary } from '@acp/contracts';
import { requestedWorkspace, type RouteContext, type RouteHandler, type WorkspaceBinding } from '../http';
import { principalFor } from '../rbac';
import { AcpError, notFound } from '../errors';
import * as workspaces from '../services/workspaces';
import { getOrganisation } from '../services/settings';

/** The workspace and the signed-in member of a workspace route (the router has already resolved both). */
function inWorkspace(rc: RouteContext): { binding: WorkspaceBinding; workspaceId: string; actor: workspaces.Actor } {
  if (!rc.binding || !rc.human) throw notFound('workspace');
  return { binding: rc.binding, workspaceId: rc.binding.ctx.workspace.workspaceId, actor: { userId: rc.human.userId, email: rc.human.email } };
}

/** The workspace `/me` describes: the one the request names, if any. A stale or malformed choice is not an error here. */
async function selected(rc: RouteContext): Promise<WorkspaceBinding | undefined> {
  let requested: string | undefined;
  try {
    requested = requestedWorkspace(rc.req);
  } catch (e) {
    if (!(e instanceof AcpError)) throw e;
  }
  return rc.tenancy.resolve(rc.root, rc.account.claims, requested);
}

export const accountHandlers: Record<string, RouteHandler> = {
  'GET /api/v1/me': async (rc) => {
    const { userId, claims } = rc.account;
    const email = await workspaces.verifiedEmail(rc.root, claims);
    const mine: WorkspaceSummary[] = await workspaces.workspacesFor(rc.root, userId);
    const me: MeResponse = {
      userId,
      email,
      workspaces: mine,
      invitations: email ? await workspaces.invitationsFor(rc.root, email) : [],
      canCreateWorkspace: await workspaces.canCreateWorkspace(rc.root, email),
      service: { name: rc.root.installation.installationName, version: rc.root.installation.version, sourceCommit: rc.root.installation.sourceCommit, demo: Boolean(rc.root.installation.demo), singleOrganisation: Boolean(rc.root.installation.singleOrganisation) },
    };
    const binding = await selected(rc);
    if (binding) {
      const { workspaceId, name } = binding.ctx.workspace;
      const principal = principalFor({ userId, email: binding.email }, binding.roles);
      const [{ organisation }, setup] = await Promise.all([getOrganisation(binding.ctx), workspaces.getSetup(binding.ctx, rc.root)]);
      me.workspace = { workspaceId, name, roles: principal.roles, permissions: [...principal.permissions].sort() as Permission[], currency: organisation.currency, setupComplete: setup.complete };
      // A context that is one workspace by construction (local server, demo) has no membership records to list.
      if (!mine.some((w) => w.workspaceId === workspaceId)) me.workspaces = [...mine, { workspaceId, name, roles: principal.roles }];
    }
    return { data: me };
  },

  'POST /api/v1/workspaces': async (rc) => {
    const { workspace, member } = await workspaces.createWorkspace(rc.root, { name: rc.body.name, currency: rc.body.currency }, rc.account);
    const data: WorkspaceSummary = { workspaceId: workspace.workspaceId, name: workspace.name, roles: member.roles };
    return { status: 201, data };
  },

  'POST /api/v1/invitations/{id}/accept': async (rc) => ({ data: await workspaces.acceptInvitation(rc.root, rc.params.id!, rc.account) }),

  'POST /api/v1/invitations/{id}/decline': async (rc) => {
    await workspaces.declineInvitation(rc.root, rc.params.id!, rc.account);
    return { data: { declined: true } };
  },

  'GET /api/v1/workspace': async (rc) => ({ data: await workspaces.getWorkspaceView(rc.root, inWorkspace(rc).binding.ctx) }),

  'POST /api/v1/setup/steps/{step}': async (rc) => {
    const { binding, actor } = inWorkspace(rc);
    return { data: await workspaces.completeSetupStep(binding.ctx, rc.root, rc.params.step!, actor.userId) };
  },

  'GET /api/v1/workspace/export': async (rc) => ({ data: await workspaces.exportWorkspace(rc.root, inWorkspace(rc).binding.ctx) }),

  'DELETE /api/v1/workspace': async (rc) => {
    const { workspaceId, actor } = inWorkspace(rc);
    // The name travels in the body, or in the query for clients that cannot send a body with DELETE.
    const ws = await workspaces.requestDeletion(rc.root, workspaceId, rc.body.confirmName ?? rc.req.query.confirmName, actor.userId);
    return { data: { workspaceId, status: ws.status } };
  },

  'GET /api/v1/members': async (rc) => ({ data: await workspaces.listMembers(rc.root, inWorkspace(rc).workspaceId) }),

  'PUT /api/v1/members/{userId}': async (rc) => {
    const { workspaceId, actor } = inWorkspace(rc);
    return { data: await workspaces.setMemberRoles(rc.root, workspaceId, rc.params.userId!, rc.body.roles, actor) };
  },

  'DELETE /api/v1/members/{userId}': async (rc) => {
    const { workspaceId, actor } = inWorkspace(rc);
    await workspaces.removeMember(rc.root, workspaceId, rc.params.userId!, actor);
    return { data: { removed: true } };
  },

  'GET /api/v1/invitations': async (rc) => ({ data: await workspaces.listInvitations(rc.root, inWorkspace(rc).workspaceId) }),

  'POST /api/v1/invitations': async (rc) => {
    const { workspaceId, actor } = inWorkspace(rc);
    return { status: 201, data: await workspaces.createInvitation(rc.root, workspaceId, { email: rc.body.email, roles: rc.body.roles }, actor) };
  },

  'DELETE /api/v1/invitations/{id}': async (rc) => {
    const { workspaceId, actor } = inWorkspace(rc);
    return { data: await workspaces.revokeInvitation(rc.root, workspaceId, rc.params.id!, actor) };
  },
};
