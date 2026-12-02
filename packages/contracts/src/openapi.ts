// SPDX-License-Identifier: Apache-2.0
import { ROUTES, type RouteDef } from './routes';

const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted (asynchronous; poll status URL)',
  401: 'Unauthenticated',
  403: 'Forbidden or policy denied (reason code in error.code)',
  404: 'Not found or not in scope',
  409: 'State conflict or idempotency conflict',
  413: 'Payload too large',
  422: 'Validation failed',
  429: 'Quota, budget or throttling limit',
  502: 'Provider error',
  503: 'Dependency unavailable (fails closed)',
};

const securityFor = (r: RouteDef) =>
  r.auth === 'jwt' ? [{ cognitoJwt: [] }] : [{ sigv4: [] }];

/** Builds an OpenAPI 3.1 document from the canonical route table. */
export function buildOpenApi(version: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of ROUTES) {
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
      name: m[1],
      in: 'path',
      required: true,
      schema: { type: 'string', maxLength: 128 },
    }));
    const op: Record<string, unknown> = {
      operationId: `${r.method.toLowerCase()}${r.path.replace(/[{}]/g, '').replace(/[^A-Za-z0-9]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : ''))}`,
      summary: r.summary,
      tags: [r.auth === 'jwt' ? 'human' : r.auth === 'iam-workload' ? 'agent' : 'deploy'],
      security: securityFor(r),
      parameters: params,
      'x-acp-service': r.service,
      'x-acp-permission': r.permission ?? null,
      responses: Object.fromEntries(
        r.responses.map((s) => [
          String(s),
          {
            description: STATUS_TEXT[s] ?? String(s),
            content: {
              'application/json': {
                schema: s >= 400 ? { $ref: '#/components/schemas/Error' } : { type: 'object' },
              },
            },
          },
        ]),
      ),
    };
    if (r.method === 'POST' || r.method === 'PATCH' || r.method === 'PUT') {
      op.requestBody = { required: false, content: { 'application/json': { schema: { type: 'object' } } } };
    }
    paths[r.path] ??= {};
    paths[r.path]![r.method.toLowerCase()] = op;
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Agent Control Plane API',
      version,
      description:
        'Human API (/api/v1, Cognito JWT), agent action plane (/agent/v1, AWS SigV4 workload identity) and deployment API (/deploy/v1, AWS SigV4 deployer identity). ACP controls agents; it never runs agents.',
      license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
    },
    components: {
      securitySchemes: {
        cognitoJwt: { type: 'oauth2', flows: { authorizationCode: { authorizationUrl: 'https://COGNITO_DOMAIN/oauth2/authorize', tokenUrl: 'https://COGNITO_DOMAIN/oauth2/token', scopes: {} } } },
        sigv4: { type: 'apiKey', name: 'Authorization', in: 'header', description: 'AWS Signature Version 4 (execute-api)' },
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message', 'requestId', 'retryable'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                requestId: { type: 'string' },
                retryable: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
    paths,
  };
}
