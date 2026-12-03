// Fleet configuration documents: generated from the shipped defaults and validated by the product validator.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateMarkdown, validateSnapshot, type ValidatedDocument } from '@acp/config';
import type { AgentCardDocument } from '@acp/contracts';
import { agentCard, fleetDocuments, type FleetModelEntry } from '../fleet/documents';
import { businessUnits } from '../fleet/release';
import { MODEL } from './fleet-fixtures';

const DEFAULTS = join(__dirname, '..', '..', 'config', 'defaults');
const active = readdirSync(DEFAULTS)
  .filter((f) => f.endsWith('.md') && f !== 'agent-card-template.md')
  .map((f) => readFileSync(join(DEFAULTS, f), 'utf8'))
  .map((markdown) => ({ docId: validateMarkdown(markdown).document!.docId, markdown }));


function snapshot(docs: Array<{ docId: string; markdown: string }>) {
  const map = new Map<string, ValidatedDocument>();
  for (const d of [...active.filter((a) => !docs.some((x) => x.docId === a.docId)), ...docs]) map.set(d.docId, validateMarkdown(d.markdown).document!);
  return map;
}

describe('fleet documents', () => {
  it('in-Region model: live mode, confirmed budgets, fleet-model, fleet-basic; all valid together', () => {
    const docs = fleetDocuments(active, MODEL);
    expect(docs.map((d) => d.docId)).toEqual(['deployment', 'budgets', 'models', 'evaluation.fleet-basic']);
    for (const d of docs) expect(validateMarkdown(d.markdown).valid).toBe(true);
    const fm = (id: string) => validateMarkdown(docs.find((d) => d.docId === id)!.markdown).document!.data as Record<string, any>;
    expect(fm('deployment').inferenceMode).toBe('live');
    expect(fm('deployment').installationName).toBe('acp');
    expect(fm('budgets')).toMatchObject({ confirmedByAdministrator: true, organisationMonthlyLimitMicroUsd: 50_000_000, perRun: { maxModelCalls: 5 } });
    expect(fm('budgets').budgets.map((b: { id: string }) => b.id)).toEqual(['standard-agent', 'fleet-agent']);
    const entry = fm('models').models.find((m: { id: string }) => m.id === 'fleet-model');
    expect(entry).toMatchObject({ provider: 'aws-bedrock', modelId: 'amazon.nova-micro-v1:0', inferenceProfileArn: null, crossRegionInference: false, enabled: true, pricing: { inputMicroUsdPerMillionTokens: 47000, currency: 'USD' } });
    const card = validateMarkdown(agentCard({ agentId: 'fleet-01', businessUnitId: 'finance', ownerUserId: '8f0c1a2b-0000-4000-8000-000000000001' }));
    expect(card.valid).toBe(true);
    const issues = validateSnapshot(snapshot(docs), [card.document!.data as unknown as AgentCardDocument]);
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('cross-Region model: discloses destinations and narrows the baseline deny to fleet-model only', () => {
    const xr: FleetModelEntry = { ...MODEL, inferenceProfileId: 'apac.amazon.nova-micro-v1:0', inferenceProfileArn: 'arn:aws:bedrock:ap-southeast-1:111111111111:inference-profile/apac.amazon.nova-micro-v1:0', crossRegionInference: true, crossRegionDestinations: ['ap-northeast-1', 'ap-southeast-1'] };
    const docs = fleetDocuments(active, xr);
    const policy = validateMarkdown(docs.find((d) => d.docId === 'policy.enterprise-baseline')!.markdown);
    expect(policy.valid).toBe(true);
    const rule = (policy.document!.data as { rules: Array<{ id: string; match: unknown }> }).rules.find((r) => r.id === 'deny-cross-region-default');
    expect(rule!.match).toEqual({ crossRegionInference: true, modelRef: { notIn: ['fleet-model'] } });
    expect(validateSnapshot(snapshot(docs)).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('reads business units from the organisation document', () => {
    expect(businessUnits(active)).toEqual(['finance', 'operations']);
  });
});
