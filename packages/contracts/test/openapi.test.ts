// SPDX-License-Identifier: Apache-2.0
// The OpenAPI document is built from the route table: one operation per route, labelled with the scope it runs
// in and the permission it needs.
import { describe, expect, it } from 'vitest';
import { buildOpenApi } from '../src/openapi';
import { ROUTES } from '../src/routes';
import { WORKSPACE_HEADER } from '../src/vocabulary';

type Op = {
  operationId: string;
  summary: string;
  tags: string[];
  security: Record<string, unknown[]>[];
  parameters: { name: string; in: string; required: boolean; schema: Record<string, unknown> }[];
  responses: Record<string, { description: string; content: { 'application/json': { schema: Record<string, unknown> } } }>;
  requestBody?: unknown;
  'x-acp-scope': string;
  'x-acp-permission': string | null;
};

const doc = buildOpenApi('9.9.9') as {
  openapi: string;
  info: { version: string; description: string; license: { identifier: string } };
  components: { securitySchemes: Record<string, unknown>; schemas: { Error: { properties: { error: { required: string[]; properties: Record<string, unknown> } } } } };
  paths: Record<string, Record<string, Op>>;
};
const opOf = (r: (typeof ROUTES)[number]) => doc.paths[r.path]![r.method.toLowerCase()]!;

describe('buildOpenApi', () => {
  it('stamps the version, OpenAPI 3.1 and the licence, and says how a workspace is named', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.version).toBe('9.9.9');
    expect(doc.info.license.identifier).toBe('Apache-2.0');
    expect(doc.info.description).toContain(WORKSPACE_HEADER);
    expect(buildOpenApi('1.0.0')).not.toEqual(doc);
    expect({ ...buildOpenApi('1.0.0'), info: null }).toEqual({ ...doc, info: null });
  });

  it('has exactly one operation per route, each with its own id', () => {
    const ops = Object.values(doc.paths).flatMap((p) => Object.values(p));
    expect(ops).toHaveLength(ROUTES.length);
    expect(new Set(ops.map((o) => o.operationId)).size).toBe(ROUTES.length);
    expect(Object.keys(doc.paths).sort()).toEqual([...new Set(ROUTES.map((r) => r.path))].sort());
    for (const r of ROUTES) {
      expect(opOf(r).operationId, r.path).toMatch(/^[a-z]+[A-Za-z0-9]*$/);
      expect(opOf(r).summary).toBe(r.summary);
    }
    expect(opOf(ROUTES.find((r) => r.method === 'PUT' && r.path === '/api/v1/use-cases/{id}/activity/{month}')!).operationId).toBe('putApiV1UseCasesIdActivityMonth');
  });

  it('tags every operation with its scope and repeats it as x-acp-scope', () => {
    for (const r of ROUTES) {
      const op = opOf(r);
      expect(op.tags, r.path).toEqual([r.scope]);
      expect(op['x-acp-scope'], r.path).toBe(r.scope);
    }
    const tags = new Set(ROUTES.map((r) => opOf(r).tags[0]));
    expect([...tags].sort()).toEqual(['account', 'workspace']);
    expect(opOf(ROUTES.find((r) => r.path === '/api/v1/me')!)['x-acp-scope']).toBe('account');
    expect(opOf(ROUTES.find((r) => r.path === '/api/v1/use-cases' && r.method === 'GET')!)['x-acp-scope']).toBe('workspace');
  });

  it('states the permission each operation needs, or null when the route itself needs none', () => {
    for (const r of ROUTES) {
      const op = opOf(r);
      expect(op['x-acp-permission'], r.path).toBe(r.permission ?? null);
      if (r.scope === 'account') expect(op['x-acp-permission'], r.path).toBeNull();
    }
    expect(opOf(ROUTES.find((r) => r.method === 'PUT' && r.path === '/api/v1/rules')!)['x-acp-permission']).toBe('rules.write');
  });

  it('secures every operation with the sign-in token; nothing is anonymous', () => {
    for (const r of ROUTES) expect(opOf(r).security, r.path).toEqual([{ cognitoJwt: [] }]);
    expect(Object.keys(doc.components.securitySchemes)).toEqual(['cognitoJwt']);
    expect(JSON.stringify(doc)).not.toMatch(/"security":\s*\[\s*\]/);
  });

  it('declares path parameters, and a request body only for methods that take one', () => {
    for (const r of ROUTES) {
      const op = opOf(r);
      const names = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      expect(op.parameters.map((p) => p.name)).toEqual(names);
      expect(op.parameters.every((p) => p.in === 'path' && p.required && p.schema.type === 'string' && p.schema.maxLength === 128)).toBe(true);
      expect(op.requestBody !== undefined, `${r.method} ${r.path}`).toBe(['POST', 'PATCH', 'PUT'].includes(r.method));
    }
  });

  it('lists each route’s responses, with the error shape for every failure', () => {
    for (const r of ROUTES) {
      const op = opOf(r);
      expect(Object.keys(op.responses).map(Number).sort()).toEqual([...r.responses].sort());
      for (const s of r.responses) {
        const resp = op.responses[String(s)]!;
        expect(resp.content['application/json'].schema).toEqual(s >= 400 ? { $ref: '#/components/schemas/Error' } : { type: 'object' });
        expect(resp.description.length).toBeGreaterThan(0);
        expect(resp.description, `${r.path} ${s}`).not.toBe(String(s));
      }
    }
    const error = doc.components.schemas.Error.properties.error;
    expect(error.required).toEqual(['code', 'message', 'requestId', 'retryable']);
    expect(Object.keys(error.properties)).toEqual(['code', 'message', 'requestId', 'retryable']);
  });
});
