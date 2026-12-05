// SPDX-License-Identifier: Apache-2.0
// The daily look at AWS: which agents exist in the account, whether the ones linked to register entries still
// match the register's decisions, and how much they were used this month and last. It changes nothing at AWS: it
// reports drift for a person to deal with. Housekeeping, not agent work. Not deployed with agentControl=off.
import { createJobHandler } from '@acp/aws-adapters';
import { agentService, workspaceService } from '@acp/core';

export const handler = createJobHandler({ agents: true }, async (ctx) => {
  if (!ctx.agents) return { skipped: 'this installation has no connection to AWS agents' };
  const organisation = await workspaceService.organisationOf(ctx);
  if (!organisation || organisation.status !== 'active') return { skipped: 'the organisation has not been set up' };
  const view = await agentService.refresh(workspaceService.workspaceContext(ctx, organisation), agentService.systemActor);
  const result = { ...view.counts, complete: view.lastCheck?.complete ?? false };
  ctx.log.info('agent-sync', result);
  return result;
});
