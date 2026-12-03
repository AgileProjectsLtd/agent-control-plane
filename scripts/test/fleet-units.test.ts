// Fleet driver pure parts: TOTP (RFC 6238 vectors), AWS Price List parsing, model resolution, schedule plan, args.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GetFoundationModelCommand, GetInferenceProfileCommand, ListInferenceProfilesCommand } from '@aws-sdk/client-bedrock';
import type { Sendable } from '../lib/aws';
import { base32Decode, totp, TotpGenerator } from '../fleet/totp';
import { fetchTokenPrices, findTokenPrices, PRICE_LIST_INDEX_URL, usdPer1kToMicroUsdPerMillion, type PriceListOffer } from '../fleet/pricing';
import { pickProfile, resolveModel, thirdPartyNotes } from '../fleet/models';
import { planSchedules, rateExpression } from '../fleet/schedule';
import { parseFleetArgs, usdToMicro } from '../fleet/args';
import { parseFleetLine, classifyLines } from '../fleet/runtime';
import { deployerPolicy, deployerRoleName, deployerTrustPolicy } from '../fleet/iam';

const FIX = join(__dirname, 'fixtures');
const offer = JSON.parse(readFileSync(join(FIX, 'bedrock-price-list-ap-southeast-1.json'), 'utf8')) as PriceListOffer;

describe('TOTP (RFC 6238 appendix B vectors)', () => {
  const keys = { sha1: Buffer.from('12345678901234567890'), sha256: Buffer.from('12345678901234567890123456789012'), sha512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234') };
  const vectors: Array<[number, string, string, string]> = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];
  it.each(vectors)('T=%i', (t, s1, s256, s512) => {
    expect(totp(keys.sha1, t * 1000, { digits: 8 })).toBe(s1);
    expect(totp(keys.sha256, t * 1000, { digits: 8, algorithm: 'sha256' })).toBe(s256);
    expect(totp(keys.sha512, t * 1000, { digits: 8, algorithm: 'sha512' })).toBe(s512);
  });
  it('decodes base32 secrets as Cognito returns them', () => {
    expect(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ').toString()).toBe('12345678901234567890');
    expect(() => base32Decode('not base32!')).toThrow();
  });
  it('never reuses a code within one 30-second step (waits for the next)', async () => {
    let now = 59_000;
    const waits: number[] = [];
    const g = new TotpGenerator('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', () => now, async (ms) => {
      waits.push(ms);
      now += ms;
    });
    const a = await g.next();
    const b = await g.next();
    expect(a).toBe('287082');
    expect(b).not.toBe(a);
    expect(waits).toHaveLength(1);
    expect(Math.floor(now / 30000)).toBe(2);
  });
});

describe('AWS Price List parsing', () => {
  it('finds standard on-demand Nova Micro prices (not batch, cache or custom-model) and converts to micro-USD per million', () => {
    expect(findTokenPrices(offer, 'Nova Micro', 'https://example.org/p')).toEqual({ inputMicroUsdPerMillionTokens: 47000, outputMicroUsdPerMillionTokens: 188000, sourceUrl: 'https://example.org/p' });
    expect(findTokenPrices(offer, 'Claude Haiku 4.5', 'https://example.org/p')).toBeNull();
  });
  it('converts decimal strings exactly', () => {
    expect(usdPer1kToMicroUsdPerMillion('0.0000470000')).toBe(47000);
    expect(usdPer1kToMicroUsdPerMillion('0.003')).toBe(3_000_000);
    expect(() => usdPer1kToMicroUsdPerMillion('0.00000000001')).toThrow(/finer/);
    expect(() => usdPer1kToMicroUsdPerMillion('1e-5')).toThrow(/format/);
  });
  it('follows region_index.json to the Region offer', async () => {
    const index = JSON.parse(readFileSync(join(FIX, 'bedrock-price-list-region-index.json'), 'utf8')) as { regions: Record<string, { currentVersionUrl: string }> };
    const urls: string[] = [];
    const get = async (url: string) => {
      urls.push(url);
      return url === PRICE_LIST_INDEX_URL ? index : offer;
    };
    const p = await fetchTokenPrices('ap-southeast-1', 'Nova Micro', get);
    expect(p?.inputMicroUsdPerMillionTokens).toBe(47000);
    expect(urls[1]).toBe(`https://pricing.us-east-1.amazonaws.com${index.regions['ap-southeast-1']!.currentVersionUrl}`);
    expect(await fetchTokenPrices('eu-north-9', 'Nova Micro', get)).toBeNull();
  });
});

function bedrock(opts: { onDemand: boolean; profiles?: Array<{ inferenceProfileId: string; models: string[] }>; profileModels?: Record<string, string[]> }): Sendable & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async send(cmd: unknown) {
      calls.push((cmd as object).constructor.name);
      if (cmd instanceof GetFoundationModelCommand) return { modelDetails: { providerName: 'Amazon', inferenceTypesSupported: opts.onDemand ? ['ON_DEMAND'] : ['INFERENCE_PROFILE'] } };
      if (cmd instanceof ListInferenceProfilesCommand) {
        return { inferenceProfileSummaries: (opts.profiles ?? []).map((p) => ({ inferenceProfileId: p.inferenceProfileId, type: 'SYSTEM_DEFINED', status: 'ACTIVE', models: p.models.map((m) => ({ modelArn: m })) })) };
      }
      if (cmd instanceof GetInferenceProfileCommand) return { models: (opts.profileModels?.[cmd.input.inferenceProfileIdentifier!] ?? []).map((modelArn) => ({ modelArn })) };
      throw new Error('unexpected command');
    },
  };
}
const fm = (r: string, id = 'amazon.nova-micro-v1:0') => `arn:aws:bedrock:${r}::foundation-model/${id}`;
const base = { model: 'nova-micro', region: 'ap-southeast-1', account: '111111111111', partition: 'aws' };

describe('model resolution', () => {
  it('uses the model in-Region when on-demand is supported', async () => {
    const b = bedrock({ onDemand: true });
    const m = await resolveModel(b, { ...base, allowCrossRegion: false });
    expect(m).toMatchObject({ modelId: 'amazon.nova-micro-v1:0', inferenceProfileArn: null, crossRegionInference: false, inferenceRegion: 'ap-southeast-1', priceListModel: 'Nova Micro', thirdParty: false });
    expect(b.calls).toEqual(['GetFoundationModelCommand']);
  });
  const profiles = [
    { inferenceProfileId: 'global.amazon.nova-micro-v1:0', models: [fm('ap-southeast-1')] },
    { inferenceProfileId: 'apac.amazon.nova-micro-v1:0', models: [fm('ap-southeast-1')] },
    { inferenceProfileId: 'apac.amazon.nova-lite-v1:0', models: [fm('ap-southeast-1', 'amazon.nova-lite-v1:0')] },
  ];
  const profileModels = { 'apac.amazon.nova-micro-v1:0': [fm('ap-southeast-1'), fm('ap-northeast-1'), fm('ap-southeast-2'), fm('ap-southeast-1')], 'global.amazon.nova-micro-v1:0': [fm('us-east-1')] };
  it('prefers a geography profile and discloses its destinations', async () => {
    const m = await resolveModel(bedrock({ onDemand: false, profiles, profileModels }), { ...base, allowCrossRegion: true });
    expect(m).toMatchObject({
      inferenceProfileId: 'apac.amazon.nova-micro-v1:0',
      inferenceProfileArn: 'arn:aws:bedrock:ap-southeast-1:111111111111:inference-profile/apac.amazon.nova-micro-v1:0',
      crossRegionInference: true,
      crossRegionDestinations: ['ap-northeast-1', 'ap-southeast-1', 'ap-southeast-2'],
    });
  });
  it('refuses cross-Region inference without --allow-cross-region and names the destinations', async () => {
    await expect(resolveModel(bedrock({ onDemand: false, profiles, profileModels }), { ...base, allowCrossRegion: false })).rejects.toThrow(/--allow-cross-region.*|ap-northeast-1/);
  });
  it('falls back to a global profile when no geography profile exists', () => {
    expect(pickProfile([{ inferenceProfileId: 'global.amazon.nova-micro-v1:0', type: 'SYSTEM_DEFINED', models: [{ modelArn: fm('us-east-1') }] }], 'amazon.nova-micro-v1:0')?.inferenceProfileId).toBe('global.amazon.nova-micro-v1:0');
    expect(pickProfile([], 'amazon.nova-micro-v1:0')).toBeUndefined();
  });
  it('explains third-party first-use steps (never accepted by the driver)', () => {
    expect(thirdPartyNotes('amazon.nova-micro-v1:0')).toEqual([]);
    const notes = thirdPartyNotes('anthropic.claude-haiku-4-5-20251001-v1:0').join(' ');
    expect(notes).toMatch(/first-time-use form/);
    expect(notes).toMatch(/Marketplace/);
    expect(notes).toMatch(/never accepts/);
  });
});

describe('schedule plan', () => {
  it('staggers rates and calls per run, ends every schedule at notAfter, and caps the window at 10 minutes', () => {
    const agents = Array.from({ length: 6 }, (_, i) => ({ agentId: `fleet-0${i + 1}`, aliasArn: `arn:aws:lambda:us-east-1:111111111111:function:fleet-0${i + 1}-prod:live` }));
    const p = planSchedules(agents, new Date('2026-12-03T10:00:00Z'), 10);
    expect(p.notAfter).toBe('2026-12-03T10:10:00.000Z');
    expect(p.schedules.map((s) => s.expression)).toEqual(['rate(1 minute)', 'rate(2 minutes)', 'rate(3 minutes)', 'rate(4 minutes)', 'rate(5 minutes)', 'rate(1 minute)']);
    expect(p.schedules.map((s) => s.input.callsPerRun)).toEqual([1, 2, 3, 1, 2, 3]);
    expect(p.schedules.every((s) => s.input.notAfter === p.notAfter)).toBe(true);
    expect(p.schedules.map((s) => s.expectedRuns)).toEqual([11, 6, 4, 3, 3, 11]);
    expect(p.expectedCalls).toBe(11 + 12 + 12 + 3 + 6 + 33);
    expect(() => planSchedules(agents, new Date(), 11)).toThrow(/1 to 10/);
    expect(rateExpression(1)).toBe('rate(1 minute)');
  });
});

describe('arguments', () => {
  it('parses up with defaults and price overrides', () => {
    const a = parseFleetArgs(['up', '--region', 'ap-southeast-1', '--admin-email', 'me@example.com', '--input-price-per-mtok', '1', '--output-price-per-mtok', '5.5']);
    expect(a).toMatchObject({ command: 'up', name: 'fleet', agents: 20, model: 'nova-micro', inputPriceMicroUsd: 1_000_000, outputPriceMicroUsd: 5_500_000, minutes: 10 });
    expect(usdToMicro('0.035', 'x')).toBe(35_000);
  });
  it('rejects unsafe or inconsistent input', () => {
    expect(() => parseFleetArgs(['start', '--minutes', '11'])).toThrow(/1 to 10/);
    expect(() => parseFleetArgs(['up', '--agents', '0'])).toThrow();
    expect(() => parseFleetArgs(['up', '--input-price-per-mtok', '1'])).toThrow(/together/);
    expect(() => parseFleetArgs(['down', '--name', 'a1', '--confirm-name', 'b1'])).toThrow(/confirm-name/);
    expect(() => parseFleetArgs(['nuke'])).toThrow(/unknown command/);
  });
});

describe('agent log lines', () => {
  it('parses text-format and JSON-format Lambda log lines', () => {
    const line = { fleet: 'call', agentId: 'fleet-01', runId: 'run_1', permitId: 'act_1', providerRequestId: 'req-1', status: 'succeeded', inputTokens: 12, outputTokens: 30, at: '2026-12-03T10:00:01Z' };
    expect(parseFleetLine(`2026-12-03T10:00:01.000Z\tabc\tINFO\t${JSON.stringify(line)}`)).toMatchObject({ fleet: 'call', permitId: 'act_1' });
    expect(parseFleetLine(JSON.stringify({ level: 'INFO', message: JSON.stringify(line) }))).toMatchObject({ fleet: 'call' });
    expect(parseFleetLine('START RequestId: abc')).toBeUndefined();
    const l = classifyLines('fleet-01', [line, { fleet: 'run', agentId: 'fleet-01', runId: 'run_1', status: 'completed', calls: 1, at: 'x' }, { fleet: 'skipped', agentId: 'fleet-01', reason: 'past_deadline', at: 'x' }, { ...line, agentId: 'fleet-02' }]);
    expect([l.calls.length, l.runs.length, l.skipped]).toEqual([1, 1, 1]);
  });
});

describe('deployer roles', () => {
  it('trusts only the caller principal and allows only this agent\'s deploy routes', () => {
    expect(deployerRoleName('fleet', 'fleet-01', 'sandbox')).toBe('acp-fleet-fleet-01-sbx-deployer');
    const trust = deployerTrustPolicy('111111111111', 'aws', 'arn:aws:iam::111111111111:role/aws-reserved/sso.amazonaws.com/AWSReservedSSO_Admin_abc');
    expect(trust.Statement[0]!.Condition.ArnEquals['aws:PrincipalArn']).toMatch(/role\/aws-reserved/);
    expect(deployerPolicy('aws', 'us-east-1', '111111111111', 'abc123', 'fleet-01').Statement[0]!.Resource).toBe('arn:aws:execute-api:us-east-1:111111111111:abc123/*/*/deploy/v1/agents/fleet-01/*');
  });
});
