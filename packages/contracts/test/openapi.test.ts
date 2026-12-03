// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { buildOpenApi } from '../src/openapi';
import { ROUTES } from '../src/routes';

type Op = {
  operationId: string;
  tags: string[];
  security: Record<string, unknown[]>[];
  parameters: { name: string; in: string; required: boolean }[];
  responses: Record<string, { description: string; content: { 'application/json': { schema: Record<string, unknown> } } }>;
  requestBody?: unknown;
  'x-acp-permission': string | null;
};

const doc = buildOpenApi('9.9.9') as {
  openapi: string;
  info: { version: string };
  paths: Record<string, Record<string, Op>>;
};

describe('buildOpenApi', () => {
  it('stamps the version and OpenAPI 3.1', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.version).toBe('9.9.9');
  });

  it('emits exactly one operation per route with unique operation ids', () => {
    const ops = Object.values(doc.paths).flatMap((p) => Object.values(p));
    expect(ops).toHaveLength(ROUTES.length);
    expect(new Set(ops.map((o) => o.operationId)).size).toBe(ROUTES.length);
  });

  it('maps auth kinds to tags and security schemes', () => {
    for (const r of ROUTES) {
      const op = doc.paths[r.path]![r.method.toLowerCase()]!;
      const tag = r.auth === 'jwt' ? 'human' : r.auth === 'iam-workload' ? 'agent' : 'deploy';
      expect(op.tags).toEqual([tag]);
      expect(op.security).toEqual(r.auth === 'jwt' ? [{ cognitoJwt: [] }] : [{ sigv4: [] }]);
      expect(op['x-acp-permission']).toBe(r.permission ?? null);
    }
    const auths = new Set(ROUTES.map((r) => r.auth));
    expect(auths).toEqual(new Set(['jwt', 'iam-workload', 'iam-deployer']));
  });

  it('declares path parameters and a request body only for write methods', () => {
    for (const r of ROUTES) {
      const op = doc.paths[r.path]![r.method.toLowerCase()]!;
      const names = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      expect(op.parameters.map((p) => p.name)).toEqual(names);
      expect(op.parameters.every((p) => p.in === 'path' && p.required)).toBe(true);
      expect(op.requestBody !== undefined).toBe(['POST', 'PATCH', 'PUT'].includes(r.method));
      expect(op.operationId).toMatch(/^[a-z]+[A-Za-z0-9]*$/);
    }
  });

  it('references the Error schema for error responses and falls back to the numeric status text', () => {
    for (const r of ROUTES) {
      const op = doc.paths[r.path]![r.method.toLowerCase()]!;
      for (const s of r.responses) {
        const resp = op.responses[String(s)]!;
        expect(resp.content['application/json'].schema).toEqual(s >= 400 ? { $ref: '#/components/schemas/Error' } : { type: 'object' });
        expect(resp.description.length).toBeGreaterThan(0);
      }
    }
  });
});
