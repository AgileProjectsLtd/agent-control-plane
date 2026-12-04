// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createHttpHandler } from '@acp/aws-adapters';
import { configService } from '@acp/core';
import { loadConfigDirectory, toMarkdown } from '@acp/config';
import { createHarness } from '../../../scripts/local/harness';
import { runOps } from '../src/ops';
import { onEvent } from '../src/seed-resource';

const defaults = () => {
  const l = loadConfigDirectory(join(__dirname, '../../../config/defaults'));
  return [...l.documents.values()].map((d) => ({ docId: d.docId, markdown: toMarkdown(d.frontMatter, d.body) }));
};
const event = (method: string, path: string, authorizer?: Record<string, unknown>, headers: Record<string, string> = {}, body?: unknown) => ({
  rawPath: path,
  headers,
  body: body === undefined ? undefined : JSON.stringify(body),
  requestContext: { requestId: 'req', stage: '$default', http: { method, path }, authorizer },
});
const adminClaims = { sub: 'admin', username: 'admin', token_use: 'access', 'cognito:groups': '[acp-administrators]' };

describe('HTTP Lambda handlers', () => {
  it('authenticate only via authorizer context and route only their own service', async () => {
    const h = await createHarness();
    const handler = createHttpHandler('control-api', () => h.ctx, {});
    expect((await handler(event('GET', '/api/v1/me', undefined, { 'x-acp-dev-user': 'admin', authorization: 'Bearer forged' }))).statusCode).toBe(401);
    const ok = await handler(event('GET', '/api/v1/me', { jwt: { claims: adminClaims } }));
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body!).data.roles).toContain('administrator');
    // ID tokens are rejected (access tokens only).
    expect((await handler(event('GET', '/api/v1/me', { jwt: { claims: { ...adminClaims, token_use: 'id' } } }))).statusCode).toBe(401);
    // An IAM caller is not an identity: only verified JWT claims are.
    expect((await handler(event('GET', '/api/v1/me', { iam: { userArn: 'arn:aws:sts::111111111111:assumed-role/some-role/session' } }))).statusCode).toBe(401);
    // Reporting routes are not served by the control API function, and the reverse.
    expect((await handler(event('GET', '/api/v1/audit', { jwt: { claims: adminClaims } }))).statusCode).toBe(404);
    const reporting = createHttpHandler('reporting-api', () => h.ctx, {});
    expect((await reporting(event('GET', '/api/v1/audit', { jwt: { claims: adminClaims } }))).statusCode).toBe(200);
    expect((await reporting(event('GET', '/api/v1/me', { jwt: { claims: adminClaims } }))).statusCode).toBe(404);
  });
  it('rejects tokens for another client or issuer when configured', async () => {
    const h = await createHarness();
    const handler = createHttpHandler('control-api', () => h.ctx, { ACP_USER_POOL_CLIENT_ID: 'client-a', ACP_JWT_ISSUER: 'https://issuer' });
    const claims = { ...adminClaims, client_id: 'client-b', iss: 'https://issuer' };
    expect((await handler(event('GET', '/api/v1/me', { jwt: { claims } }))).statusCode).toBe(401);
    expect((await handler(event('GET', '/api/v1/me', { jwt: { claims: { ...claims, client_id: 'client-a' } } }))).statusCode).toBe(200);
  });
});

describe('ops and seeding', () => {
  it('seed custom resource is idempotent, never overwrites, and creates the first admin once', async () => {
    const h = await createHarness({ seed: false });
    const r1 = await onEvent(h.ctx, { RequestType: 'Create', ResourceProperties: { AdminEmail: 'first-admin@example.org' } }, defaults);
    expect(String(r1.Data.Seeded).split(',')).toHaveLength(defaults().length);
    expect(r1.Data.AdminCreated).toBe('true');
    // Customer edits the budgets document; a later stack update must not overwrite it.
    const manifest = await configService.getManifest(h.ctx);
    const original = (await configService.loadRevision(h.ctx, 'budgets', manifest!.documents.budgets!.revision)).markdown;
    const md = original.replace('organisationMonthlyLimitMicroUsd: 100000000', 'organisationMonthlyLimitMicroUsd: 250000000');
    expect(md).not.toBe(original);
    const up = await configService.uploadRevision(h.ctx, md, 'admin');
    await configService.activate(h.ctx, [{ docId: 'budgets', revision: up.meta.revision }], manifest!.revision, 'admin');
    const r2 = await onEvent(h.ctx, { RequestType: 'Update', PhysicalResourceId: r1.PhysicalResourceId, ResourceProperties: { AdminEmail: 'first-admin@example.org' } }, defaults);
    expect(r2.Data.Seeded).toBe('');
    expect(r2.Data.AdminCreated).toBe('false');
    const active = await configService.loadActiveConfig(h.ctx);
    expect(active.budgets.organisationMonthlyLimitMicroUsd).toBe(250_000_000);
    expect((await onEvent(h.ctx, { RequestType: 'Delete', PhysicalResourceId: 'x' }, defaults)).Data.retained).toBe('true');
  });
  it('exports, re-imports unchanged documents as no-ops, and activates validated changes', async () => {
    const h = await createHarness();
    const exp = (await runOps(h.ctx, { action: 'export-config' }, defaults)) as { documents: Array<{ docId: string; markdown: string }> };
    expect(exp.documents.map((d) => d.docId).sort()).toEqual(defaults().map((d) => d.docId).sort());
    const same = (await runOps(h.ctx, { action: 'import-config', documents: exp.documents.map((d) => ({ markdown: d.markdown })), activate: true, actor: 'ops' }, defaults)) as { results: Array<{ status: string }> };
    expect(same.results.every((r) => r.status === 'unchanged')).toBe(true);
    const org = exp.documents.find((d) => d.docId === 'organisation')!.markdown.replace('name: My Organisation', 'name: Example Group');
    const changed = await runOps(h.ctx, { action: 'import-config', documents: [{ markdown: org }], activate: true, actor: 'ops' }, defaults);
    expect(changed.activated).toBe(true);
    expect((await configService.loadActiveConfig(h.ctx)).organisation.name).toBe('Example Group');
    const bad = await runOps(h.ctx, { action: 'import-config', documents: [{ markdown: '---\nkind: Organisation\nschemaVersion: 1\n---\n' }], activate: true, actor: 'ops' }, defaults);
    expect(bad.activated).toBe(false);
    await expect(runOps(h.ctx, { action: 'nope' } as never, defaults)).rejects.toThrow();
  });
});
