// SPDX-License-Identifier: Apache-2.0
// Canonical HTTP route table. The OpenAPI document, the API Gateway route
// definitions (CDK) and the core router are all checked against this list.
import type { Permission } from './vocabulary';

export type RouteAuth = 'jwt';
export type ServiceName = 'control-api' | 'reporting-api';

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
  h('POST', '/api/v1/agents/{id}/activate', 'control-api', 'Mark a draft entry as in use', 'agents.activate', [200, 401, 403, 409]),
  h('POST', '/api/v1/agents/{id}/suspend', 'control-api', 'Record that an entry is switched off', 'agents.suspend', [200, 401, 403, 409]),
  h('POST', '/api/v1/agents/{id}/resume', 'control-api', 'Record that a suspended entry is switched back on', 'agents.suspend', [200, 401, 403, 409, 422]),
  h('POST', '/api/v1/agents/{id}/retire', 'control-api', 'Retire an agent (history retained)', 'agents.retire', [200, 401, 403, 409]),
  h('POST', '/api/v1/suspensions', 'control-api', 'Bulk suspend by business unit or model', 'agents.suspend', [200, 401, 403, 422]),
  h('GET', '/api/v1/config', 'control-api', 'List active document metadata and manifest', 'config.read'),
  h('GET', '/api/v1/config/{id}', 'control-api', 'Active document content', 'config.read', [200, 401, 403, 404]),
  h('GET', '/api/v1/config/{id}/revisions', 'control-api', 'Revision history', 'config.read', [200, 401, 403, 404]),
  h('POST', '/api/v1/config/{id}/revisions', 'control-api', 'Upload draft revision', 'config.write', [201, 401, 403, 409, 413, 422]),
  h('GET', '/api/v1/config/{id}/revisions/{rev}', 'control-api', 'Revision content', 'config.read', [200, 401, 403, 404]),
  h('POST', '/api/v1/config/{id}/validate', 'control-api', 'Validate and preview impact', 'config.read', [200, 401, 403, 422]),
  h('POST', '/api/v1/config/{id}/activate', 'control-api', 'Conditional authorised activation (config.activate, or config.activate.budget / config.activate.models for those kinds)', undefined, [200, 401, 403, 409, 422]),
  h('GET', '/api/v1/config-export', 'control-api', 'Export all active Markdown documents', 'config.read'),
  h('GET', '/api/v1/models', 'control-api', 'Model catalogue', 'config.read'),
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
];

export const routeKey = (r: Pick<RouteDef, 'method' | 'path'>): string => `${r.method} ${r.path}`;
