// SPDX-License-Identifier: Apache-2.0
// The console's sections. A person sees only the ones their roles in this workspace allow.
import type { Permission } from '@acp/contracts';
import type { IconName } from '@acp/ui';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Shown when the person holds any of these; shown to every member when absent. */
  anyOf?: readonly Permission[];
}

export const NAV: readonly NavItem[] = [
  { to: '/overview', label: 'Overview', icon: 'grid' },
  { to: '/use-cases', label: 'Use cases', icon: 'rows', anyOf: ['usecases.read'] },
  { to: '/approvals', label: 'Approvals', icon: 'approve', anyOf: ['usecases.read'] },
  { to: '/aws-agents', label: 'AWS agents', icon: 'cpu', anyOf: ['agents.read'] },
  { to: '/cost-and-value', label: 'Cost and value', icon: 'wallet', anyOf: ['activity.write', 'budgets.write', 'benefits.write', 'benefits.validate', 'dashboards.cfo'] },
  { to: '/rules', label: 'Rules', icon: 'shield', anyOf: ['usecases.read'] },
  { to: '/audit', label: 'Audit', icon: 'list', anyOf: ['audit.read'] },
  { to: '/people', label: 'People', icon: 'users' },
  { to: '/settings', label: 'Settings', icon: 'sliders', anyOf: ['organisation.write', 'workspace.admin'] },
];

export function navFor(permissions: readonly Permission[]): NavItem[] {
  const held = new Set(permissions);
  return NAV.filter((n) => !n.anyOf || n.anyOf.some((p) => held.has(p)));
}
