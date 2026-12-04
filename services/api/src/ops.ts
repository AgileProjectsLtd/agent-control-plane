// SPDX-License-Identifier: Apache-2.0
// Operator actions on the hosted service, invoked directly with AWS credentials (lambda:InvokeFunction on this
// function is an operator permission). Never routed through API Gateway. None of them reads what a workspace
// holds: the operator sees that a workspace exists, never its register.
import { createJobHandler } from '@acp/aws-adapters';
import type { OpsAction } from '@acp/contracts';
import { workspaceService, type AppContext } from '@acp/core';

type WorkspaceRecord = Awaited<ReturnType<typeof workspaceService.listWorkspaces>>[number];

/** What the operator is shown about a workspace: that it exists and its status. Not its people, not its data. */
export const describeWorkspace = (w: WorkspaceRecord) => ({
  workspaceId: w.workspaceId,
  name: w.name,
  status: w.status,
  createdAt: w.createdAt,
  ...(w.suspendedReason ? { suspendedReason: w.suspendedReason } : {}),
  ...(w.deletionRequestedAt ? { deletionRequestedAt: w.deletionRequestedAt, deletionRequestedBy: w.deletionRequestedBy } : {}),
  ...(w.deletedAt ? { deletedAt: w.deletedAt } : {}),
});

const workspaceId = (v: unknown): string => {
  if (typeof v !== 'string' || !v) throw new Error('workspaceId is required');
  return v;
};

export async function runOps(ctx: AppContext, event: OpsAction): Promise<Record<string, unknown>> {
  switch (event?.action) {
    case 'list-workspaces': {
      const workspaces = (await workspaceService.listWorkspaces(ctx)).map(describeWorkspace);
      return { count: workspaces.length, workspaces };
    }
    case 'suspend-workspace':
      return { workspace: describeWorkspace(await workspaceService.suspendWorkspace(ctx, workspaceId(event.workspaceId), event.reason)) };
    case 'restore-workspace':
      return { workspace: describeWorkspace(await workspaceService.restoreWorkspace(ctx, workspaceId(event.workspaceId))) };
    case 'delete-workspace':
      // Marks the workspace for deletion and ends access at once; its data is erased by the purge.
      return { workspace: describeWorkspace(await workspaceService.operatorDelete(ctx, workspaceId(event.workspaceId), event.reason)) };
    case 'purge':
      return { ...(await workspaceService.purgeDeleted(ctx)) };
    default:
      throw new Error('unknown ops action');
  }
}

export const handler = createJobHandler({}, (ctx, event: OpsAction) => runOps(ctx, event));
