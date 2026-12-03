import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createHttpHandler } from '@acp/aws-adapters';
import { configService } from '@acp/core';
import { loadConfigDirectory, toMarkdown } from '@acp/config';
import { createHarness, DEFAULTS_DIR } from '../../../scripts/local/harness';
import { externalAgentRun, governedReleaseScenario } from '../../../scripts/local/scenario';
import { runOps } from '../src/ops';
import { onEvent } from '../src/seed-resource';
import { createDispatchHandler } from '../../tool-gateway/src/dispatch';
import { createTelemetryHandler } from '../../telemetry/src/index';
import { createControllerHandler } from '../../iam-controller/src/index';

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

describe('HTTP Lambda handlers', () => {
  it('authenticate only via authorizer context and route only their own service', async () => {
    const h = await createHarness();
    const handler = createHttpHandler('control-api', () => h.ctx, {});
    expect((await handler(event('GET', '/api/v1/me', undefined, { 'x-acp-dev-user': 'admin', authorization: 'Bearer forged' }))).statusCode).toBe(401);
    const ok = await handler(event('GET', '/api/v1/me', { jwt: { claims: { sub: 'admin', username: 'admin', token_use: 'access', 'cognito:groups': '[acp-administrators]' } } }));
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body!).data.roles).toContain('administrator');
    // ID tokens are rejected (access tokens only).
    expect((await handler(event('GET', '/api/v1/me', { jwt: { claims: { sub: 'admin', token_use: 'id', 'cognito:groups': '[acp-administrators]' } } }))).statusCode).toBe(401);
    // Model permit routes are not served by the control API function.
    expect((await handler(event('POST', '/agent/v1/runs/run_x/model-permits'))).statusCode).toBe(404);
    // Human JWTs never authorise machine routes.
    const model = createHttpHandler('model-permits', () => h.ctx, {});
    expect((await model(event('POST', '/agent/v1/runs/run_00000000000000000000000000/model-permits', { jwt: { claims: { sub: 'admin', token_use: 'access', 'cognito:groups': '[acp-administrators]' } } }, {}, {}))).statusCode).toBe(401);
  });
  it('rejects tokens for another client or issuer when configured', async () => {
    const h = await createHarness();
    const handler = createHttpHandler('control-api', () => h.ctx, { ACP_USER_POOL_CLIENT_ID: 'client-a', ACP_JWT_ISSUER: 'https://issuer' });
    const claims = { sub: 'admin', token_use: 'access', client_id: 'client-b', iss: 'https://issuer', 'cognito:groups': '[acp-administrators]' };
    expect((await handler(event('GET', '/api/v1/me', { jwt: { claims } }))).statusCode).toBe(401);
    expect((await handler(event('GET', '/api/v1/me', { jwt: { claims: { ...claims, client_id: 'client-a' } } }))).statusCode).toBe(200);
  });
});

describe('ops and seeding', () => {
  it('seed custom resource is idempotent, never overwrites, and creates the first admin once', async () => {
    const h = await createHarness({ seed: false });
    const r1 = await onEvent(h.ctx, { RequestType: 'Create', ResourceProperties: { AdminEmail: 'first-admin@example.org' } }, defaults);
    expect(String(r1.Data.Seeded).split(',').length).toBeGreaterThan(5);
    expect(r1.Data.AdminCreated).toBe('true');
    // Customer edits the budgets document; a later stack update must not overwrite it.
    const manifest = await configService.getManifest(h.ctx);
    const md = (await configService.loadRevision(h.ctx, 'budgets', manifest!.documents.budgets!.revision)).markdown.replace('confirmedByAdministrator: false', 'confirmedByAdministrator: true');
    const up = await configService.uploadRevision(h.ctx, md, 'admin');
    await configService.activate(h.ctx, [{ docId: 'budgets', revision: up.meta.revision }], manifest!.revision, 'admin');
    const r2 = await onEvent(h.ctx, { RequestType: 'Update', PhysicalResourceId: r1.PhysicalResourceId, ResourceProperties: { AdminEmail: 'first-admin@example.org' } }, defaults);
    expect(r2.Data.Seeded).toBe('');
    expect(r2.Data.AdminCreated).toBe('false');
    const active = await configService.loadActiveConfig(h.ctx);
    expect(active.budgets.confirmedByAdministrator).toBe(true);
    expect((await onEvent(h.ctx, { RequestType: 'Delete', PhysicalResourceId: 'x' }, defaults)).Data.retained).toBe('true');
  });
  it('exports, re-imports unchanged documents as no-ops, and activates validated changes', async () => {
    const h = await createHarness();
    const exp = (await runOps(h.ctx, { action: 'export-config' }, defaults)) as { documents: Array<{ docId: string; markdown: string }> };
    expect(exp.documents.length).toBeGreaterThan(10);
    const same = (await runOps(h.ctx, { action: 'import-config', documents: exp.documents.map((d) => ({ markdown: d.markdown })), activate: true, actor: 'ops' }, defaults)) as { results: Array<{ status: string }> };
    expect(same.results.every((r) => r.status === 'unchanged')).toBe(true);
    const org = exp.documents.find((d) => d.docId === 'organisation')!.markdown.replace('name: My Organisation', 'name: Example Group');
    const changed = await runOps(h.ctx, { action: 'import-config', documents: [{ markdown: org }], activate: true, actor: 'ops' }, defaults);
    expect(changed.activated).toBe(true);
    expect((await configService.loadActiveConfig(h.ctx)).organisation.name).toBe('Example Group');
    const bad = await runOps(h.ctx, { action: 'import-config', documents: [{ markdown: '---\nkind: Organisation\nschemaVersion: 1\n---\n' }], activate: true, actor: 'ops' }, defaults);
    expect(bad.activated).toBe(false);
    const doctor = await runOps(h.ctx, { action: 'doctor' }, defaults);
    expect(doctor.checks).toBeDefined();
    await expect(runOps(h.ctx, { action: 'nope' } as never, defaults)).rejects.toThrow();
  });
});

describe('queue consumers', () => {
  it('dispatcher reports partial batch failures and executes once under duplicates', async () => {
    const h = await createHarness({ queue: true });
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'q-1');
    const ap = await h.as('approver').get(`/api/v1/approvals/${run.approvalId}`);
    await h.as('approver').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.body.data.payloadHash });
    const [msg] = h.ctx.collectingQueue!.drain('approvals');
    const dispatch = createDispatchHandler(() => h.ctx);
    const body = JSON.stringify(msg);
    const res = await dispatch({ Records: [{ messageId: 'm1', body }, { messageId: 'm2', body }, { messageId: 'm3', body: 'not json' }] });
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'm3' }]);
    expect(h.ctx.store.dump().approvals!.find((a) => a.approvalId === run.approvalId)!.state).toBe('dispatched');
  });
  it('telemetry consumer is idempotent', async () => {
    const h = await createHarness();
    const handler = createTelemetryHandler(() => h.ctx);
    const body = JSON.stringify({ type: 'telemetry.event', payload: { runId: 'run_1', agentId: 'a', stage: 'sandbox', event: { eventId: 'e1', type: 'step', at: 'now' } } });
    expect((await handler({ Records: [{ messageId: '1', body }, { messageId: '2', body }] })).batchItemFailures).toEqual([]);
    expect(h.ctx.store.dump().runs!.filter((i) => i.sk === 'EVENT#e1').length).toBe(1);
  });
});

describe('iam-controller handler', () => {
  it('rejects malformed requests and validates role names', async () => {
    const calls: string[] = [];
    const handler = createControllerHandler(() => ({ simulated: true, apply: async () => { calls.push('apply'); return { exists: true } as never; }, observe: async (n) => { calls.push(`observe:${n}`); return { exists: false } as never; } }));
    expect(await handler({ op: 'delete' } as never)).toEqual({ ok: false, error: 'invalid request' });
    expect(await handler({ op: 'observe', roleName: 'bad name/../x' })).toEqual({ ok: false, error: 'invalid request' });
    expect(await handler({ op: 'observe', roleName: 'acp-acp-x-prod' })).toMatchObject({ ok: true });
    expect(calls).toEqual(['observe:acp-acp-x-prod']);
  });
});

void DEFAULTS_DIR;
