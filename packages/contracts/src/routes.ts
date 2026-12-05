// SPDX-License-Identifier: Apache-2.0
// Canonical HTTP route table. The OpenAPI document, the API Gateway route
// definitions (CDK) and the core router are all checked against this list.
import type { Permission } from './vocabulary';

/**
 * `account` routes need only a signed-in person. `workspace` routes run inside one workspace: the request names
 * it, the person must be a member, and the handler only ever sees that workspace's data.
 */
export type RouteScope = 'account' | 'workspace';

export interface RouteDef {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  scope: RouteScope;
  summary: string;
  /** Minimum permission for workspace routes; object-level checks happen in handlers. */
  permission?: Permission;
  responses: number[];
}

const DEFAULT = [200, 401, 403];
const WRITE = [200, 401, 403, 404, 409, 422];
const a = (method: RouteDef['method'], path: string, summary: string, responses: number[] = DEFAULT): RouteDef => ({ method, path, scope: 'account', summary, responses });
const w = (method: RouteDef['method'], path: string, summary: string, permission: Permission | undefined, responses: number[] = DEFAULT): RouteDef => ({ method, path, scope: 'workspace', summary, permission, responses });

export const ROUTES: RouteDef[] = [
  // ---- account ----
  a('GET', '/api/v1/me', 'The signed-in person, their workspaces and waiting invitations'),
  a('POST', '/api/v1/workspaces', 'Create a workspace; the creator becomes its administrator', [201, 401, 409, 422]),
  a('POST', '/api/v1/invitations/{id}/accept', 'Accept an invitation sent to your verified email address', [200, 401, 403, 404, 409]),
  a('POST', '/api/v1/invitations/{id}/decline', 'Decline an invitation', [200, 401, 404, 409]),

  // ---- workspace, organisation and people ----
  w('GET', '/api/v1/workspace', 'Workspace details, organisation and setup checklist', undefined),
  w('PUT', '/api/v1/organisation', 'Change the organisation name, currency and business units', 'organisation.write', WRITE),
  w('POST', '/api/v1/setup/steps/{step}', 'Mark a setup step as done', 'workspace.admin', [200, 401, 403, 422]),
  w('GET', '/api/v1/workspace/export', 'Export everything the workspace holds', 'workspace.admin'),
  w('DELETE', '/api/v1/workspace', 'Delete the workspace and all of its data', 'workspace.admin', [200, 401, 403, 422]),
  w('GET', '/api/v1/members', 'People in the workspace and their roles', undefined),
  w('PUT', '/api/v1/members/{userId}', 'Change a member’s roles (last administrator protected)', 'members.admin', WRITE),
  w('DELETE', '/api/v1/members/{userId}', 'Remove a member (last administrator protected)', 'members.admin', [200, 401, 403, 404, 409]),
  w('GET', '/api/v1/invitations', 'Invitations sent from this workspace', 'members.admin'),
  w('POST', '/api/v1/invitations', 'Invite a colleague by email address', 'members.admin', [201, 401, 403, 409, 422]),
  w('DELETE', '/api/v1/invitations/{id}', 'Revoke an invitation', 'members.admin', [200, 401, 403, 404]),

  // ---- register ----
  w('GET', '/api/v1/use-cases', 'List use cases', 'usecases.read'),
  w('POST', '/api/v1/use-cases', 'Register a use case as an idea, or as already in use', 'usecases.write', [201, 401, 403, 409, 422]),
  w('POST', '/api/v1/use-cases/import', 'Check or register up to 200 use cases from a spreadsheet in one request', 'usecases.write', [200, 401, 403, 409, 422]),
  w('GET', '/api/v1/use-cases/{id}', 'Use-case detail', 'usecases.read', [200, 401, 403, 404]),
  w('PUT', '/api/v1/use-cases/{id}', 'Save the card with the expected revision', 'usecases.write', WRITE),
  w('GET', '/api/v1/use-cases/{id}/card', 'Export the card as Markdown', 'usecases.read', [200, 401, 403, 404]),
  w('POST', '/api/v1/use-cases/{id}/assess', 'Record that an idea has been assessed', 'usecases.assess', [200, 401, 403, 404, 409]),
  w('POST', '/api/v1/use-cases/{id}/go-live', 'Record that an approved use case is in use', 'usecases.golive', [200, 401, 403, 404, 409]),
  w('POST', '/api/v1/use-cases/{id}/pause', 'Pause a use case; a linked AWS agent is switched off', 'usecases.pause', [200, 401, 403, 404, 409, 422]),
  w('POST', '/api/v1/use-cases/{id}/resume', 'Resume a paused use case; a linked AWS agent is switched back on', 'usecases.pause', [200, 401, 403, 404, 409]),
  w('POST', '/api/v1/use-cases/{id}/retire', 'Retire a use case (history retained); a linked AWS agent is switched off', 'usecases.retire', [200, 401, 403, 404, 409]),
  w('POST', '/api/v1/use-cases/{id}/review', 'Confirm the entry is still accurate', 'usecases.write', [200, 401, 403, 404, 409]),
  w('POST', '/api/v1/pauses', 'Pause every use case of a business unit or provider', 'usecases.pause', [200, 401, 403, 422]),

  // ---- AWS agents (the installation's own AWS account) ----
  w('GET', '/api/v1/aws-agents', 'Agents found in the AWS account and whether each is in the register', 'agents.read'),
  w('POST', '/api/v1/aws-agents/refresh', 'Look at AWS again now: agents, their state and usage', 'agents.manage', [200, 401, 403, 409]),
  w('PUT', '/api/v1/use-cases/{id}/aws-agent', 'Link a use case to an agent found in the AWS account', 'agents.manage', WRITE),
  w('DELETE', '/api/v1/use-cases/{id}/aws-agent', 'Remove the link between a use case and its AWS agent', 'agents.manage', [200, 401, 403, 404, 409]),
  w('POST', '/api/v1/use-cases/{id}/aws-agent/apply', 'Try again to apply the recorded decision (off or on) at AWS', 'usecases.pause', [200, 401, 403, 404, 409]),

  // ---- approvals and rules ----
  w('GET', '/api/v1/approvals', 'Approval requests, newest first', 'usecases.read'),
  w('GET', '/api/v1/use-cases/{id}/approvals', 'Approval requests for a use case', 'usecases.read', [200, 401, 403, 404]),
  w('POST', '/api/v1/use-cases/{id}/approvals', 'Ask for a use case, or an exception to a rule, to be approved', 'usecases.write', [201, 401, 403, 404, 409, 422]),
  w('POST', '/api/v1/approvals/{id}/decide', 'Sign off or reject an approval request', 'approvals.decide', WRITE),
  w('POST', '/api/v1/approvals/{id}/withdraw', 'Withdraw your own approval request', 'usecases.read', [200, 401, 403, 404, 409]),
  w('GET', '/api/v1/rules', 'The rules and which are switched on', 'usecases.read'),
  w('PUT', '/api/v1/rules', 'Switch rules on or off', 'rules.write', WRITE),

  // ---- cost, usage and value ----
  w('GET', '/api/v1/activity', 'Recorded usage and cost for one month, by use case', 'usecases.read', [200, 401, 403, 422]),
  w('GET', '/api/v1/use-cases/{id}/activity', 'Recorded usage and cost for a use case, by month', 'usecases.read', [200, 401, 403, 404]),
  w('PUT', '/api/v1/use-cases/{id}/activity/{month}', 'Record or correct a month’s usage and cost', 'activity.write', WRITE),
  w('GET', '/api/v1/budgets', 'Monthly limits compared with recorded cost', 'usecases.read'),
  w('PUT', '/api/v1/budgets', 'Change monthly limits', 'budgets.write', WRITE),
  w('GET', '/api/v1/use-cases/{id}/benefits', 'Benefit records for a use case', 'usecases.read', [200, 401, 403, 404]),
  w('POST', '/api/v1/use-cases/{id}/benefits', 'Enter benefit evidence', 'benefits.write', [201, 401, 403, 404, 409, 422]),
  w('GET', '/api/v1/benefits', 'Benefit review queue', 'benefits.validate'),
  w('POST', '/api/v1/benefits/{id}/validate', 'Finance validation', 'benefits.validate', WRITE),
  w('POST', '/api/v1/benefits/{id}/realise', 'Finance confirms a validated benefit was realised', 'benefits.validate', [200, 401, 403, 404, 409]),

  // ---- reporting and audit ----
  w('GET', '/api/v1/dashboards/{role}', 'One executive view', undefined, [200, 401, 403, 404, 422]),
  w('GET', '/api/v1/metrics/{metric}', 'One metric broken down by a known dimension', undefined, [200, 401, 403, 404, 422]),
  w('GET', '/api/v1/metrics-export', 'CSV export of an executive view', undefined, [200, 401, 403, 422]),
  w('GET', '/api/v1/audit', 'Audit events, filtered and paginated', 'audit.read', [200, 401, 403, 422]),
  w('GET', '/api/v1/audit-export', 'CSV export of audit events', 'audit.read', [200, 401, 403, 422]),
];

export const routeKey = (r: Pick<RouteDef, 'method' | 'path'>): string => `${r.method} ${r.path}`;
