// SPDX-License-Identifier: Apache-2.0
// What the administrator of the AWS account can ask of an installation, invoked directly with AWS credentials
// (lambda:InvokeFunction on this function). Never routed through API Gateway. None of these reads the register.
// The `ac` CLI is the usual way to call them (`ac install`, `ac admin`, `ac status`).
import { createJobHandler } from '@acp/aws-adapters';
import type { OpsAction } from '@acp/contracts';
import { workspaceService, type AppContext } from '@acp/core';

type WorkspaceRecord = Awaited<ReturnType<typeof workspaceService.listWorkspaces>>[number];

/** What is shown about the organisation's workspace: that it exists and its status. Not its people, not its data. */
export const describeWorkspace = (w: WorkspaceRecord) => ({
  workspaceId: w.workspaceId,
  name: w.name,
  status: w.status,
  createdAt: w.createdAt,
  ...(w.suspendedReason ? { suspendedReason: w.suspendedReason } : {}),
  ...(w.deletionRequestedAt ? { deletionRequestedAt: w.deletionRequestedAt, deletionRequestedBy: w.deletionRequestedBy } : {}),
  ...(w.deletedAt ? { deletedAt: w.deletedAt } : {}),
});

export async function runOps(ctx: AppContext, event: OpsAction): Promise<Record<string, unknown>> {
  switch (event?.action) {
    case 'status': {
      const organisation = await workspaceService.organisationOf(ctx);
      return {
        installation: ctx.installation.installationName,
        version: ctx.installation.version,
        adminEmail: ctx.installation.singleOrganisation?.adminEmail ?? null,
        organisation: organisation ? describeWorkspace(organisation) : null,
        // A deleted organisation is erased by the daily run, or at once by `purge`.
        awaitingErasure: (await workspaceService.listWorkspaces(ctx, 'deleting')).length,
      };
    }
    case 'invite-administrator':
      return { ...(await workspaceService.inviteAdministrator(ctx, event.email)) };
    case 'purge':
      return { ...(await workspaceService.purgeDeleted(ctx)) };
    default:
      throw new Error('unknown ops action');
  }
}

// The sign-in directory is needed to give an administrator their account.
export const handler = createJobHandler({ directory: true }, (ctx, event: OpsAction) => runOps(ctx, event));
