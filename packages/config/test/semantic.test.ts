// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { docIdFor, kindForDocId, validateFrontMatter, validateMarkdown } from '../src/index';
import { frontMatterOf, md } from './fixtures';

const errors = (fm: Record<string, unknown>) => validateFrontMatter(fm).issues.filter((i) => i.severity === 'error');
const warnings = (fm: Record<string, unknown>) => validateFrontMatter(fm).issues.filter((i) => i.severity === 'warning');
const msgs = (issues: { message: string }[]) => issues.map((i) => i.message);

describe('docIdFor / kindForDocId', () => {
  it('builds singleton and instance ids', () => {
    expect(docIdFor('Organisation')).toBe('organisation');
    expect(docIdFor('ModelCatalogue', 'ignored')).toBe('models');
    expect(docIdFor('ScenarioProfile', 'code-review')).toBe('scenario.code-review');
    expect(docIdFor('Dashboard', 'cfo')).toBe('dashboard.cfo');
  });

  it('requires an id for multi-instance kinds', () => {
    expect(() => docIdFor('Dashboard')).toThrow('Dashboard requires an id');
    expect(() => docIdFor('AgentCard', '')).toThrow('AgentCard requires an id');
  });

  it('maps doc ids back to kinds', () => {
    expect(kindForDocId('organisation')).toBe('Organisation');
    expect(kindForDocId('dashboard.cfo')).toBe('Dashboard');
    expect(kindForDocId('agent-card.x.y')).toBe('AgentCard');
    expect(kindForDocId('policy.enterprise-baseline')).toBeUndefined();
    expect(kindForDocId('unknown.thing')).toBeUndefined();
    expect(kindForDocId('')).toBeUndefined();
  });
});

describe('validateFrontMatter: schema errors', () => {
  it('rejects a missing or non-string kind', () => {
    expect(validateFrontMatter({}).kind).toBeUndefined();
    expect(validateFrontMatter({ kind: 42 }).issues[0]!.path).toBe('/kind');
  });

  it('reports a missing schemaVersion with the received value', () => {
    expect(validateFrontMatter({ kind: 'Roles' })).toEqual({
      kind: 'Roles',
      issues: [{ path: '/schemaVersion', message: 'unsupported schemaVersion undefined; supported: 1', severity: 'error' }],
    });
  });

  it('formats enum and const failures', () => {
    const fm = frontMatterOf('config/defaults/agent-card-template.md');
    fm.risk = 'maybe';
    expect(msgs(errors(fm))).toContainEqual(expect.stringMatching(/^must be one of: .*low.*high/));
    const roles = frontMatterOf('config/defaults/roles.md');
    roles.roles[0].permissions = ['not-a-permission'];
    expect(errors(roles).some((i) => i.path === '/roles/0/permissions/0' && i.message.startsWith('must be one of:'))).toBe(true);
  });

  it('formats const failures with the expected value', () => {
    const fm = frontMatterOf('config/defaults/organisation.md');
    fm.id = 'acme';
    fm.currency = 'EUR';
    expect(errors(fm)).toEqual([
      { path: '/id', message: 'must equal "default"', severity: 'error' },
      { path: '/currency', message: 'must equal "USD"', severity: 'error' },
    ]);
  });

  it('reports root-level problems at "/" and deduplicates repeated issues', () => {
    const fm = frontMatterOf('config/defaults/organisation.md');
    delete fm.name;
    const issues = errors(fm);
    expect(issues).toContainEqual({ path: '/', message: "must have required property 'name'", severity: 'error' });
    const keys = issues.map((i) => `${i.path}|${i.message}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('semantic rules', () => {
  it('Organisation: duplicate business unit ids', () => {
    const fm = frontMatterOf('config/defaults/organisation.md');
    fm.businessUnits.push({ id: 'finance', name: 'Finance 2' });
    expect(errors(fm)).toEqual([{ path: '/businessUnits', message: 'duplicate business unit id "finance"', severity: 'error' }]);
  });

  describe('ModelCatalogue', () => {
    const base = () => frontMatterOf('config/defaults/models.md');
    it('rejects duplicate model ids', () => {
      const fm = base();
      fm.models.push({ ...fm.models[0] });
      expect(msgs(errors(fm))).toEqual(['duplicate model id "demo-model"']);
    });

    it('rejects enabling a placeholder Bedrock model and warns about unknown pricing', () => {
      const fm = base();
      fm.models[1].enabled = true;
      expect(errors(fm)).toEqual([{ path: '/models/1/modelId', message: 'enabled model must reference a verified model ID', severity: 'error' }]);
      expect(warnings(fm).map((w) => w.path)).toEqual(['/models/1/pricing']);
    });

    it('warns when only one price is unknown and is silent once both are known', () => {
      const fm = base();
      Object.assign(fm.models[1], { enabled: true, modelId: 'anthropic.example-v1:0' });
      fm.models[1].pricing.inputMicroUsdPerMillionTokens = 3_000_000;
      expect(msgs(warnings(fm))).toEqual(['pricing unknown: cost cannot be estimated for this model']);
      fm.models[1].pricing.outputMicroUsdPerMillionTokens = 15_000_000;
      expect(validateFrontMatter(fm).issues).toEqual([]);
    });

    it('does not apply Bedrock rules to disabled or non-Bedrock models', () => {
      const fm = base();
      fm.models[0].modelId = 'REPLACE_ME';
      expect(validateFrontMatter(fm).issues).toEqual([]);
    });

    it('requires disclosed destinations and an inference profile for cross-region inference', () => {
      const fm = base();
      fm.models[1].crossRegionInference = true;
      expect(errors(fm)).toEqual([
        { path: '/models/1/crossRegionDestinations', message: 'cross-region inference requires disclosed destination regions', severity: 'error' },
        { path: '/models/1/inferenceProfileArn', message: 'cross-region inference requires an explicitly approved inference profile', severity: 'error' },
      ]);
      fm.models[1].crossRegionDestinations = [];
      expect(msgs(errors(fm))).toContain('cross-region inference requires disclosed destination regions');
      fm.models[1].crossRegionDestinations = ['us-west-2'];
      fm.models[1].inferenceProfileArn = 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.example-v1:0';
      expect(errors(fm)).toEqual([]);
    });
  });

  describe('Roles', () => {
    const base = () => frontMatterOf('config/defaults/roles.md');
    it('rejects duplicate roles and group bindings', () => {
      const fm = base();
      fm.roles[1] = { ...fm.roles[0] };
      fm.groupBindings.push({ ...fm.groupBindings[0] });
      expect(msgs(errors(fm))).toEqual(['duplicate role "ceo"', 'duplicate group "acp-ceo"']);
    });

    it('warns when the administrator can validate benefits', () => {
      const fm = base();
      const i = fm.roles.findIndex((r: { id: string }) => r.id === 'administrator');
      fm.roles[i].permissions.push('benefits.validate');
      expect(warnings(fm)).toEqual([{ path: `/roles/${i}/permissions`, message: 'administrator role should not validate benefits', severity: 'warning' }]);
    });

    it('rejects permissions and roles outside the closed set', () => {
      const fm = base();
      fm.roles[0].permissions.push('approvals.decide');
      fm.groupBindings[0].roles = ['approver'];
      expect(errors(fm).map((i) => i.path)).toEqual(['/roles/0/permissions/2', '/groupBindings/0/roles/0']);
    });
  });

  describe('Budgets', () => {
    it('rejects duplicate budget ids', () => {
      const fm = frontMatterOf('config/defaults/budgets.md');
      fm.budgets.push({ ...fm.budgets[0] });
      expect(validateFrontMatter(fm).issues).toEqual([{ path: '/budgets', message: 'duplicate budget id "standard-agent"', severity: 'error' }]);
    });

    it('accepts a document without named budgets', () => {
      const fm = frontMatterOf('config/defaults/budgets.md');
      delete fm.budgets;
      expect(validateFrontMatter(fm).issues).toEqual([]);
    });

    it('rejects the run limits and confirmation flag of the earlier model', () => {
      const fm = frontMatterOf('config/defaults/budgets.md');
      fm.confirmedByAdministrator = true;
      fm.perRun = { maxModelCalls: 1 };
      expect(msgs(errors(fm))).toEqual(['unknown field "confirmedByAdministrator"', 'unknown field "perRun"']);
    });
  });

  describe('Dashboard', () => {
    const base = () => frontMatterOf('config/defaults/dashboards/cfo.md');
    it('requires requiredRole to match the id', () => {
      const fm = base();
      fm.requiredRole = 'ceo';
      expect(errors(fm)).toEqual([{ path: '/requiredRole', message: 'requiredRole must match dashboard id in V1', severity: 'error' }]);
    });

    it('requires a metric, a single kpi metric and groupBy for charts', () => {
      const fm = base();
      fm.widgets = [
        { type: 'kpi', metrics: ['model_cost_usd'], title: 'a' },
        { type: 'line', metrics: ['model_cost_usd'], title: 'b' },
        { type: 'bar', metrics: ['model_cost_usd'], title: 'c' },
        { type: 'table', metrics: ['model_cost_usd'], title: 'd' },
      ];
      expect(errors(fm)).toEqual([
        { path: '/widgets/0/metric', message: 'kpi widget requires a single metric', severity: 'error' },
        { path: '/widgets/1/groupBy', message: 'line widget requires groupBy', severity: 'error' },
        { path: '/widgets/2/groupBy', message: 'bar widget requires groupBy', severity: 'error' },
        { path: '/widgets/3/groupBy', message: 'table widget requires groupBy', severity: 'error' },
      ]);
    });

    it('rejects widgets with no metrics', () => {
      const fm = base();
      fm.widgets = [{ type: 'line', groupBy: 'day', title: 'x' }];
      const r = validateFrontMatter(fm);
      // Either the schema or the semantic rule must reject a widget without metrics.
      expect(r.issues.filter((i) => i.severity === 'error').length).toBeGreaterThan(0);
    });

    it('rejects metrics that cannot be grouped by the requested dimension', () => {
      const fm = base();
      fm.widgets = [{ type: 'bar', metrics: ['registered_agents'], groupBy: 'model', title: 'x' }];
      expect(errors(fm)).toEqual([{ path: '/widgets/0/groupBy', message: 'metric registered_agents cannot be grouped by model', severity: 'error' }]);
    });

    it('rejects unknown metrics', () => {
      const fm = base();
      fm.widgets = [{ type: 'kpi', metric: 'approvals_pending', title: 'x' }];
      expect(errors(fm)).toEqual([{ path: '/widgets/0', message: 'unknown metric "approvals_pending"', severity: 'error' }]);
    });
  });

  describe('ScenarioProfile', () => {
    const base = () => frontMatterOf('config/demo/scenarios/code-review.md');
    it('accepts the shipped profile', () => {
      expect(errors(base())).toEqual([]);
    });

    it('requires id to equal agentId', () => {
      const fm = base();
      fm.agentId = 'other-agent';
      expect(errors(fm)).toEqual([{ path: '/id', message: 'scenario profile id must equal agentId', severity: 'error' }]);
    });

    it('rejects inverted ranges', () => {
      const fm = base();
      fm.tokens.input = [10, 1];
      fm.tokens.output = [5, 4];
      fm.modelCallsPerRun = [3, 1];
      fm.history.runsPerDay = [70, 40];
      expect(errors(fm).map((i) => i.path)).toEqual(['/tokens/input', '/tokens/output', '/modelCallsPerRun', '/history/runsPerDay']);
      expect(new Set(msgs(errors(fm)))).toEqual(new Set(['range minimum exceeds maximum']));
    });

    it('accepts an optional human review share and rejects fields of the earlier simulation', () => {
      const fm = base();
      fm.probabilities.humanReview = 40;
      expect(errors(fm)).toEqual([]);
      fm.steps = [{ toolId: 'x', onDeny: 'fail' }];
      expect(msgs(errors(fm))).toEqual(['unknown field "steps"']);
    });
  });

  it('AgentCard: the shipped template is valid and needs only the register fields', () => {
    const fm = frontMatterOf('config/defaults/agent-card-template.md');
    expect(validateFrontMatter(fm).issues).toEqual([]);
    for (const k of ['businessOwnerUserId', 'technicalOwnerUserId', 'budgetRef', 'successMetric', 'benefitMethod']) delete fm[k];
    expect(validateFrontMatter(fm).issues).toEqual([]);
    fm.toolRefs = ['x'];
    expect(msgs(errors(fm))).toEqual(['unknown field "toolRefs"']);
  });

  it('DeploymentSettings: has no semantic rules beyond the schema', () => {
    expect(validateFrontMatter(frontMatterOf('config/defaults/deployment.md')).issues).toEqual([]);
  });
});

describe('validateMarkdown', () => {
  it('returns parse issues for malformed documents', () => {
    expect(validateMarkdown('no front matter')).toEqual({
      valid: false,
      issues: [{ path: '/', message: 'document must begin with YAML front matter delimited by ---', severity: 'error' }],
    });
  });

  it('keeps warnings on valid documents', () => {
    const fm = frontMatterOf('config/defaults/models.md');
    Object.assign(fm.models[1], { enabled: true, modelId: 'anthropic.example-v1:0' });
    const r = validateMarkdown(md(fm));
    expect(r.valid).toBe(true);
    expect(r.document!.docId).toBe('models');
    expect(r.document!.issues).toEqual(r.issues);
    expect(r.issues.map((i) => i.severity)).toEqual(['warning']);
  });

  it('builds instance doc ids from the document id', () => {
    expect(validateMarkdown(md(frontMatterOf('config/defaults/dashboards/cfo.md'))).document!.docId).toBe('dashboard.cfo');
    expect(validateMarkdown(md(frontMatterOf('config/defaults/agent-card-template.md'))).document!.docId).toBe('agent-card.invoice-review');
  });

  it('is invalid when semantic errors are present', () => {
    const fm = frontMatterOf('config/defaults/organisation.md');
    fm.businessUnits.push({ ...fm.businessUnits[0] });
    const r = validateMarkdown(md(fm));
    expect(r.valid).toBe(false);
    expect(r.document).toBeUndefined();
  });
});
