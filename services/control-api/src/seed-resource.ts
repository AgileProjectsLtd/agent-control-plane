// SPDX-License-Identifier: Apache-2.0
// CloudFormation custom resource: idempotently seeds missing default documents (never
// overwrites customer edits) and invites the first administrator if absent. Delete retains data.
import { createAwsContext, type Env } from '@acp/aws-adapters';
import { configService, type AppContext } from '@acp/core';
import { loadBundledDefaults, type DefaultDocument } from './defaults';
import { createAdmin } from './ops';

export interface CustomResourceEvent {
  RequestType: 'Create' | 'Update' | 'Delete';
  PhysicalResourceId?: string;
  ResourceProperties?: { AdminEmail?: string; Version?: string };
}

export async function onEvent(ctx: AppContext, event: CustomResourceEvent, defaults: () => DefaultDocument[]) {
  const physicalId = event.PhysicalResourceId ?? `acp-seed-${ctx.installation.installationName}`;
  if (event.RequestType === 'Delete') return { PhysicalResourceId: physicalId, Data: { retained: 'true' } };
  const seeded = await configService.seedDefaults(ctx, defaults(), 'system');
  let admin: Record<string, unknown> = { skipped: true };
  const email = event.ResourceProperties?.AdminEmail;
  if (email) admin = await createAdmin(ctx, email);
  return { PhysicalResourceId: physicalId, Data: { Seeded: seeded.seeded.join(','), Skipped: String(seeded.skipped.length), AdminCreated: String(admin.created ?? false) } };
}

export const handler = async (event: CustomResourceEvent, context?: { invokedFunctionArn?: string }) => {
  const ctx = createAwsContext(process.env as Env, { directory: true }, context?.invokedFunctionArn);
  return onEvent(ctx, event, loadBundledDefaults);
};
