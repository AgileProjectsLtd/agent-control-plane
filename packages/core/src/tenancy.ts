// SPDX-License-Identifier: Apache-2.0
// Tenancy for the hosted service: many workspaces in shared storage, each person a member of some of them.
import { WORKSPACE_ID_REGEX } from '@acp/contracts';
import type { Tenancy } from './http';
import { userIdOf } from './rbac';
import { getMembership, getWorkspace, membershipsOf, workspaceContext } from './services/workspaces';

/**
 * Resolves the workspace for a request from the membership records, read strongly consistently every time: a
 * removed member, a suspended workspace or a deleted one stops working on the very next request. Nothing is
 * cached and nothing in the token is trusted beyond who the person is.
 */
export function hostedTenancy(): Tenancy {
  return {
    async resolve(root, claims, requested) {
      const userId = userIdOf(claims);
      if (requested !== undefined) {
        if (!WORKSPACE_ID_REGEX.test(requested)) return undefined;
        const [member, workspace] = await Promise.all([getMembership(root, requested, userId), getWorkspace(root, requested)]);
        if (!member || !workspace || workspace.status !== 'active') return undefined;
        return { ctx: workspaceContext(root, workspace), roles: member.roles, email: member.email };
      }
      // Nothing named: only an unambiguous answer is given. membershipsOf re-reads each base record.
      const mine = (await membershipsOf(root, userId)).filter((m) => m.workspace.status === 'active');
      if (mine.length !== 1) return undefined;
      const { workspace, member } = mine[0]!;
      return { ctx: workspaceContext(root, workspace), roles: member.roles, email: member.email };
    },
  };
}
