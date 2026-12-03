// `pnpm fleet up` orchestration with fake AWS clients: preflight warnings, model and price resolution, the install
// and Bedrock-logging child commands, resumable steps, and configuration through the ops Lambda (backed here by the
// local harness). Stops at the Cognito step, which the fake refuses. Real AWS behaviour is not verified here.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarness } from '../local/harness';
import { runOps } from '../../services/control-api/src/ops';
import type { Sendable } from '../lib/aws';
import type { Io } from '../lib/io';
import type { FleetClients } from '../fleet/aws';
import type { FleetDeps } from '../fleet/deps';
import { parseFleetArgs } from '../fleet/args';
import { up } from '../fleet/up';
import { loadState } from '../fleet/state';
import { PRICE_LIST_INDEX_URL } from '../fleet/pricing';

const FIX = join(__dirname, 'fixtures');
const json = (f: string) => JSON.parse(readFileSync(join(FIX, f), 'utf8'));
const by = (handlers: Record<string, (input: any) => unknown>): Sendable => ({
  async send(cmd: unknown) {
    const name = (cmd as object).constructor.name.replace(/Command$/, '');
    const h = handlers[name];
    if (!h) throw Object.assign(new Error(`unexpected ${name}`), { name: 'UnexpectedCall' });
    const r = await h((cmd as { input: unknown }).input);
    if (r instanceof Error) throw r;
    return r;
  },
});

async function setup(logging: string | undefined) {
  const h = await createHarness();
  const out: string[] = [];
  const execs: string[] = [];
  const io: Io = { log: (m = '') => void out.push(m), warn: (m) => void out.push(`WARN ${m}`), ask: async () => '', exec: async (cmd, args) => (execs.push([cmd, ...args].join(' ')), { code: 0, stdout: '' }) };
  const outputs = { ApiUrl: 'https://abc123.execute-api.ap-southeast-1.amazonaws.com', AgentApiId: 'abc123', UserPoolId: 'ap-southeast-1_x', AutomationClientId: 'auto1', ConsoleUrl: 'https://d1.cloudfront.net' };
  const aws = {
    region: 'ap-southeast-1',
    sts: by({ GetCallerIdentity: () => ({ Account: '111111111111', Arn: 'arn:aws:sts::111111111111:assumed-role/Admin/me', UserId: 'AROAEXAMPLE:me' }) }),
    cfn: by({ DescribeStacks: (i) => ({ Stacks: [{ StackName: i.StackName, StackStatus: 'CREATE_COMPLETE', Outputs: Object.entries(outputs).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })) }] }) }),
    lambda: by({
      GetAccountSettings: () => ({ AccountLimit: { ConcurrentExecutions: 10 } }),
      Invoke: async (i) => ({ Payload: new TextEncoder().encode(JSON.stringify(await runOps(h.ctx as never, JSON.parse(new TextDecoder().decode(i.Payload)), () => []))) }),
    }),
    bedrock: by({
      GetFoundationModel: () => ({ modelDetails: { providerName: 'Amazon', inferenceTypesSupported: ['ON_DEMAND'] } }),
      GetModelInvocationLoggingConfiguration: () => (logging ? { loggingConfig: { s3Config: { bucketName: logging } } } : {}),
    }),
    cognito: by({ AdminCreateUser: () => Object.assign(new Error('stop here'), { name: 'TestStop' }) }),
    dynamodb: by({}),
    s3: by({}),
    iam: by({}),
    scheduler: by({}),
    logs: by({}),
    organizations: by({}),
  } as unknown as FleetClients;
  const deps: FleetDeps = {
    io,
    aws: () => aws,
    now: () => new Date('2026-12-03T00:00:00Z'),
    repoRoot: join(__dirname, '..', '..'),
    nodeVersion: 'v22.20.0',
    stateDir: mkdtempSync(join(tmpdir(), 'fleet-up-')),
    fetchJson: async (url) => (url === PRICE_LIST_INDEX_URL ? json('bedrock-price-list-region-index.json') : json('bedrock-price-list-ap-southeast-1.json')),
    sleep: async () => undefined,
  };
  return { h, deps, out, execs };
}

const args = (...extra: string[]) => parseFleetArgs(['up', '--region', 'ap-southeast-1', '--admin-email', 'me@example.com', '--yes', '--agents', '4', ...extra]);

describe('pnpm fleet up (fake AWS)', () => {
  it('stops before replacing another Bedrock logging destination, then resumes and configures the installation', async () => {
    const { h, deps, out, execs } = await setup('someone-elses-bucket');
    await expect(up(deps, args())).rejects.toThrow(/--replace-logging/);
    expect(out.join('\n')).toMatch(/Lambda concurrency limit is 10/);
    expect(execs[0]).toBe('pnpm ac install --name fleet --region ap-southeast-1 --admin-email me@example.com --automation-client --bootstrap --tag acp:fleet=fleet --yes');
    const s1 = loadState('fleet', deps.stateDir)!;
    expect(s1.model).toMatchObject({ modelId: 'amazon.nova-micro-v1:0', pricing: { inputMicroUsdPerMillionTokens: 47000, outputMicroUsdPerMillionTokens: 188000, effectiveDate: '2026-12-03' } });
    expect(Object.keys(s1.steps)).toEqual(['install']);

    await expect(up(deps, args('--replace-logging'))).rejects.toThrow(/stop here/);
    expect(execs.filter((e) => e.includes(' ac install'))).toHaveLength(1);
    expect(execs.at(-1)).toBe('pnpm ac bedrock-logging --name fleet --region ap-southeast-1 --enable --yes');
    const s2 = loadState('fleet', deps.stateDir)!;
    expect(Object.keys(s2.steps)).toEqual(['install', 'bedrock-logging', 'config']);
    expect(s2.loggingReplaced).toBe(true);
    expect(s2.agents.map((a) => `${a.agentId}:${a.businessUnitId}`)).toEqual(['fleet-01:finance', 'fleet-02:operations', 'fleet-03:finance', 'fleet-04:operations']);
    const models = (await h.as('cto').get('/api/v1/models')).body.data;
    expect(models.inferenceMode).toBe('live');
    expect(models.budgetsConfirmed).toBe(true);
    expect(models.models.find((m: { id: string }) => m.id === 'fleet-model')).toMatchObject({ modelId: 'amazon.nova-micro-v1:0', blockedReason: 'model_preflight_missing' });
  });

  it('requires prices when the model is not in the price list', async () => {
    const { deps } = await setup(undefined);
    await expect(up(deps, args('--model', 'anthropic.claude-haiku-4-5-20251001-v1:0'))).rejects.toThrow(/--input-price-per-mtok/);
  });
});
