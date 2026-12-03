// SPDX-License-Identifier: Apache-2.0
// Canonical HTTP route table. The OpenAPI document, the API Gateway route
// definitions (CDK) and the core router are all checked against this list.
import type { Permission } from './vocabulary';

export type RouteAuth = 'jwt' | 'iam-workload' | 'iam-deployer';
export type ServiceName =
  | 'control-api'
  | 'model-permits'
  | 'tool-gateway'
  | 'run-api'
  | 'approvals'
  | 'reporting-api';

export interface RouteDef {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  auth: RouteAuth;
  service: ServiceName;
  summary: string;
  /** Minimum permission; object-level scope checks happen in handlers. */
  permission?: Permission;
  responses: number[];
}

const h = (
  method: RouteDef['method'],
  path: string,
  service: ServiceName,
  summary: string,
  permission: Permission | undefined,
  responses: number[] = [200, 401, 403],
): RouteDef => ({ method, path, auth: 'jwt', service, summary, permission, responses });
const m = (method: RouteDef['method'], path: string, service: ServiceName, summary: string, responses: number[]): RouteDef => ({
  method,
  path,
  auth: 'iam-workload',
  service,
  summary,
  responses,
});
const d = (method: RouteDef['method'], path: string, summary: string, responses: number[]): RouteDef => ({
  method,
  path,
  auth: 'iam-deployer',
  service: 'control-api',
  summary,
  responses,
});

export const ROUTES: RouteDef[] = [
  h('GET', '/api/v1/me', 'control-api', 'Roles, scopes and installation status', undefined),
  h('GET', '/api/v1/health', 'control-api', 'Authenticated installation health', 'health.read'),
  h('GET', '/api/v1/setup', 'control-api', 'Setup wizard status', 'setup.admin'),
  h('POST', '/api/v1/setup/steps/{step}', 'control-api', 'Complete a setup wizard step', 'setup.admin', [200, 401, 403, 409, 422]),
  h('GET', '/api/v1/users', 'control-api', 'List application users', 'users.admin'),
  h('POST', '/api/v1/users', 'control-api', 'Invite a user (administrator invitation, no self-registration)', 'users.admin', [201, 401, 403, 409, 422]),
  h('PUT', '/api/v1/users/{userId}/groups', 'control-api', 'Set group membership (last administrator protected)', 'users.admin', [200, 401, 403, 409, 422]),
  h('GET', '/api/v1/agents', 'control-api', 'List scoped agents', 'agents.read'),
  h('POST', '/api/v1/agents', 'control-api', 'Register a draft agent from an Agent Card', 'agents.write', [201, 401, 403, 409, 422]),
  h('GET', '/api/v1/agents/{id}', 'control-api', 'Agent detail', 'agents.read', [200, 401, 403, 404]),
  h('PATCH', '/api/v1/agents/{id}', 'control-api', 'Save draft Agent Card with expected revision', 'agents.write', [200, 401, 403, 404, 409, 422]),
  h('GET', '/api/v1/agents/{id}/card', 'control-api', 'Export Agent Card Markdown', 'agents.read', [200, 401, 403, 404]),
  h('POST', '/api/v1/agents/{id}/bindings', 'control-api', 'Bind an existing workload or deployer IAM role to an agent stage', 'permissions.apply', [201, 401, 403, 409, 422]),
  h('DELETE', '/api/v1/agents/{id}/bindings/{bindingId}', 'control-api', 'Revoke a binding', 'permissions.apply', [200, 401, 403, 404]),
  h('GET', '/api/v1/agents/{id}/versions', 'control-api', 'List versions', 'agents.read'),
  h('POST', '/api/v1/agents/{id}/versions', 'control-api', 'Create a release candidate', 'releases.submit', [201, 401, 403, 409, 422]),
  h('GET', '/api/v1/agents/{id}/versions/{v}', 'control-api', 'Version detail', 'agents.read', [200, 401, 403, 404]),
  h('POST', '/api/v1/agents/{id}/versions/{v}/test', 'control-api', 'Record an external test request and return its manifest (no execution)', 'releases.submit', [200, 401, 403, 409]),
  h('POST', '/api/v1/agents/{id}/versions/{v}/submit', 'control-api', 'Submit immutable candidate for review', 'releases.submit', [200, 401, 403, 409, 422]),
  h('POST', '/api/v1/agents/{id}/versions/{v}/approve', 'control-api', 'Independent release review decision', 'releases.approve', [200, 401, 403, 409, 422]),
  h('POST', '/api/v1/agents/{id}/versions/{v}/activate', 'control-api', 'Activate a verified, externally deployed release', 'releases.activate', [200, 401, 403, 409, 422]),
  h('POST', '/api/v1/agents/{id}/versions/{v}/rollback', 'control-api', 'Authorise rollback to a previously approved digest after revalidation', 'releases.approve', [200, 401, 403, 409, 422]),
  h('POST', '/api/v1/agents/{id}/versions/{v}/withdraw', 'control-api', 'Withdraw a candidate', 'releases.submit', [200, 401, 403, 409]),
  h('GET', '/api/v1/releases', 'control-api', 'Release workspace: versions of every visible agent and their runs in progress', 'agents.read'),
  h('POST', '/api/v1/agents/{id}/suspend', 'control-api', 'Stop future controlled actions', 'agents.suspend', [200, 401, 403, 409]),
  h('POST', '/api/v1/agents/{id}/resume', 'control-api', 'Explicit authorised resume with revalidation', 'agents.suspend', [200, 401, 403, 409, 422]),
  h('POST', '/api/v1/agents/{id}/retire', 'control-api', 'Retire an agent (history retained)', 'agents.retire', [200, 401, 403, 409]),
  h('GET', '/api/v1/agents/{id}/model-breaker', 'control-api', 'Model circuit breaker state per stage', 'agents.read'),
  h('POST', '/api/v1/agents/{id}/model-breaker/reset', 'control-api', 'Resume model access after a tripped circuit breaker has been investigated', 'agents.suspend', [200, 401, 403, 404, 409, 422]),
  h('POST', '/api/v1/suspensions', 'control-api', 'Bulk suspend by business unit, model or capability', 'agents.suspend', [200, 401, 403, 422]),
  h('GET', '/api/v1/agents/{id}/permissions', 'control-api', 'Desired and observed IAM, evidence and coverage', 'permissions.read', [200, 401, 403, 404]),
  h('POST', '/api/v1/agents/{id}/permissions/reconcile', 'control-api', 'Request scoped IAM verification', 'permissions.read', [202, 401, 403, 404]),
  h('POST', '/api/v1/agents/{id}/permissions/apply', 'control-api', 'Authorised validated desired-state change', 'permissions.apply', [202, 401, 403, 404, 409, 422]),
  h('GET', '/api/v1/agents/{id}/runs', 'control-api', 'List runs for an agent', 'runs.read'),
  h('GET', '/api/v1/runs/{id}', 'control-api', 'Scoped run detail and trace', 'runs.read', [200, 401, 403, 404]),
  h('GET', '/api/v1/config', 'control-api', 'List active document metadata and manifest', 'config.read'),
  h('GET', '/api/v1/config/{id}', 'control-api', 'Active document content', 'config.read', [200, 401, 403, 404]),
  h('GET', '/api/v1/config/{id}/revisions', 'control-api', 'Revision history', 'config.read', [200, 401, 403, 404]),
  h('POST', '/api/v1/config/{id}/revisions', 'control-api', 'Upload draft revision', 'config.write', [201, 401, 403, 409, 413, 422]),
  h('GET', '/api/v1/config/{id}/revisions/{rev}', 'control-api', 'Revision content', 'config.read', [200, 401, 403, 404]),
  h('POST', '/api/v1/config/{id}/validate', 'control-api', 'Validate and preview impact', 'config.read', [200, 401, 403, 422]),
  h('POST', '/api/v1/config/{id}/activate', 'control-api', 'Conditional authorised activation (config.activate, or config.activate.policy / config.activate.budget for those kinds)', undefined, [200, 401, 403, 409, 422]),
  h('GET', '/api/v1/config-export', 'control-api', 'Export all active Markdown documents', 'config.read'),
  h('GET', '/api/v1/models', 'control-api', 'Model catalogue with preflight status', 'config.read'),
  h('POST', '/api/v1/models/{id}/preflight', 'control-api', 'Verify model availability metadata (no inference permission used)', 'models.manage', [200, 401, 403, 404, 422]),
  h('GET', '/api/v1/tools', 'control-api', 'Tool catalogue', 'config.read'),
  h('GET', '/api/v1/approvals', 'approvals', 'Scoped approval inbox', 'approvals.read'),
  h('GET', '/api/v1/approvals/{id}', 'approvals', 'Exact requested action', 'approvals.read', [200, 401, 403, 404]),
  h('POST', '/api/v1/approvals/{id}/decision', 'approvals', 'Exact action decision', 'approvals.decide', [200, 401, 403, 404, 409, 422]),
  h('GET', '/api/v1/dashboards/{role}', 'reporting-api', 'Allowed aggregate metrics and completeness', undefined, [200, 401, 403, 404]),
  h('GET', '/api/v1/metrics/{metric}', 'reporting-api', 'Metric drill-down by known dimension', undefined, [200, 401, 403, 404, 422]),
  h('GET', '/api/v1/metrics-export', 'reporting-api', 'Scoped CSV export of dashboard metrics', undefined, [200, 401, 403, 422]),
  h('GET', '/api/v1/agents/{id}/benefits', 'reporting-api', 'Benefit records for an agent', 'agents.read'),
  h('POST', '/api/v1/agents/{id}/benefits', 'reporting-api', 'Enter benefit evidence', 'benefits.write', [201, 401, 403, 409, 422]),
  h('GET', '/api/v1/benefits', 'reporting-api', 'Benefit review queue', 'benefits.validate'),
  h('POST', '/api/v1/benefits/{id}/validate', 'reporting-api', 'Finance validation', 'benefits.validate', [200, 401, 403, 404, 409, 422]),
  h('POST', '/api/v1/benefits/{id}/realise', 'reporting-api', 'Finance confirms a validated benefit was realised', 'benefits.validate', [200, 401, 403, 404, 409]),
  h('GET', '/api/v1/audit', 'reporting-api', 'Scoped filter and paginated events', 'audit.read'),
  h('GET', '/api/v1/audit-export', 'reporting-api', 'Scoped CSV export of audit events', 'audit.read'),

  m('POST', '/agent/v1/runs', 'run-api', 'Register a reported run (no execution)', [201, 200, 401, 403, 409, 422, 429, 503]),
  m('POST', '/agent/v1/runs/{id}/model-permits', 'model-permits', 'Ask permission for one model call: checks policy, the model allowlist and budget, reserves worst-case cost (ACP never calls the model)', [201, 200, 401, 403, 404, 409, 422, 429, 503]),
  m('POST', '/agent/v1/runs/{id}/model-permits/{permitId}/usage', 'model-permits', 'Report the actual usage of a permitted model call; settles the reservation', [200, 401, 403, 404, 409, 422]),
  m('POST', '/agent/v1/runs/{id}/tools/{toolId}', 'tool-gateway', 'Controlled tool request', [200, 202, 401, 403, 404, 409, 422, 429, 503]),
  m('GET', '/agent/v1/runs/{id}/actions/{actionId}', 'run-api', 'Poll approval/tool outcome', [200, 401, 403, 404]),
  m('POST', '/agent/v1/runs/{id}/heartbeat', 'run-api', 'Heartbeat and telemetry events', [202, 401, 403, 404, 422]),
  m('POST', '/agent/v1/runs/{id}/complete', 'run-api', 'Report technical and functional outcome', [200, 401, 403, 404, 409, 422]),
  m('POST', '/agent/v1/runs/{id}/outcomes', 'run-api', 'Report a separately identified business outcome', [201, 200, 401, 403, 404, 422]),
  m('GET', '/agent/v1/config', 'run-api', 'Approved configuration for the bound agent and stage', [200, 401, 403]),

  d('GET', '/deploy/v1/agents/{id}/releases/{v}/manifest', 'Approved artifact manifest for scoped CI/CD identity', [200, 401, 403, 404, 409]),
  d('POST', '/deploy/v1/agents/{id}/releases/{v}/evidence', 'Deployment evidence for independent verification', [200, 401, 403, 404, 409, 422]),
  d('POST', '/deploy/v1/agents/{id}/releases/{v}/evaluations', 'Sandbox evaluation evidence', [201, 200, 401, 403, 404, 409, 422]),
];

export const routeKey = (r: Pick<RouteDef, 'method' | 'path'>): string => `${r.method} ${r.path}`;
