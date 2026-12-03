// SPDX-License-Identifier: Apache-2.0
import type { Permission } from '@acp/contracts';

/** Whether the signed-in person may publish (activate) a revision of this configuration document. */
export function activationPermitted(can: (p: Permission) => boolean, docId: string): boolean {
  if (can('config.activate')) return true;
  if (docId.startsWith('policy.')) return can('config.activate.policy');
  if (docId === 'budgets') return can('config.activate.budget');
  return false;
}
