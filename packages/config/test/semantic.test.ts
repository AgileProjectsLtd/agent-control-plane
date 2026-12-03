// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { docIdFor, kindForDocId, validateFrontMatter, validateMarkdown, validateToolInput } from '../src/index';
import { frontMatterOf, md } from './fixtures';

const errors = (fm: Record<string, unknown>) => validateFrontMatter(fm).issues.filter((i) => i.severity === 'error');
const warnings = (fm: Record<string, unknown>) => validateFrontMatter(fm).issues.filter((i) => i.severity === 'warning');
const msgs = (issues: { message: string }[]) => issues.map((i) => i.message);

describe('docIdFor / kindForDocId', () => {
  it('builds singleton and instance ids', () => {
    expect(docIdFor('Organisation')).toBe('organisation');
    expect(docIdFor('ToolCatalogue', 'ignored')).toBe('tools');
    expect(docIdFor('PolicySet', 'baseline')).toBe('policy.baseline');
    expect(docIdFor('Dashboard', 'cfo')).toBe('dashboard.cfo');
  });

  it('requires an id for multi-instance kinds', () => {
    expect(() => docIdFor('PolicySet')).toThrow('PolicySet requires an id');
    expect(() => docIdFor('AgentCard', '')).toThrow('AgentCard requires an id');
  });

  it('maps doc ids back to kinds', () => {
    expect(kindForDocId('organisation')).toBe('Organisation');
    expect(kindForDocId('policy.enterprise-baseline')).toBe('PolicySet');
    expect(kindForDocId('agent-card.x.y')).toBe('AgentCard');
    expect(kindForDocId('permissions-boundary')).toBe('PermissionsBoundary');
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
    const fm = frontMatterOf('config/defaults/policy-baseline.md');
    fm.rules[0].effect = 'maybe';
    expect(msgs(errors(fm))).toContainEqual(expect.stringMatching(/^must be one of: .*allow.*deny/));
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
      expect(msgs(warnings(fm))).toEqual(['pricing unknown: cost will be marked incomplete and budget-controlled production inference is blocked']);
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

  describe('PolicySet', () => {
    const base = () => frontMatterOf('config/defaults/policy-baseline.md');
    it('rejects duplicate rule ids', () => {
      const fm = base();
      fm.rules.push({ ...fm.rules[0] });
      expect(msgs(errors(fm))).toEqual(['duplicate rule id "deny-unregistered"']);
    });

    it.each([
      ['business_unit', '/scope/businessUnitId', 'required for business_unit scope'],
      ['agent', '/scope/agentId', 'required for agent scope'],
      ['stage', '/scope/stage', 'required for stage scope'],
    ])('requires the scope target for %s scope', (level, path, message) => {
      const fm = base();
      fm.scope = { level };
      expect(errors(fm)).toEqual([{ path, message, severity: 'error' }]);
    });

    it('accepts complete scopes and a missing scope (enterprise)', () => {
      for (const scope of [{ level: 'business_unit', businessUnitId: 'finance' }, { level: 'agent', agentId: 'a' }, { level: 'stage', stage: 'sandbox' }]) {
        const fm = base();
        fm.scope = scope;
        expect(errors(fm)).toEqual([]);
      }
      const fm = base();
      delete fm.scope;
      expect(errors(fm)).toEqual([]);
    });

    it('type-checks match values for scalar, equals, in and notIn conditions', () => {
      const fm = base();
      fm.rules = [
        { id: 'a', action: 'run.start', match: { registered: 'yes' }, effect: 'deny' },
        { id: 'b', action: 'run.start', match: { registered: { equals: 'true' } }, effect: 'deny' },
        { id: 'c', action: 'tool.invoke', match: { capability: { in: ['read_only', true] } }, effect: 'deny' },
        { id: 'd', action: 'tool.invoke', match: { toolApproved: { notIn: ['no'] } }, effect: 'deny' },
        { id: 'e', action: 'tool.invoke', match: { toolId: { exists: true }, stage: { equals: 'sandbox' } }, effect: 'deny' },
      ];
      expect(errors(fm)).toEqual([
        { path: '/rules/0/match/registered', message: 'registered expects boolean values', severity: 'error' },
        { path: '/rules/1/match/registered', message: 'registered expects boolean values', severity: 'error' },
        { path: '/rules/2/match/capability', message: 'capability expects string values', severity: 'error' },
        { path: '/rules/3/match/toolApproved', message: 'toolApproved expects boolean values', severity: 'error' },
      ]);
    });

    it('restricts require_approval to tool.invoke and approverRole to approval rules', () => {
      const fm = base();
      fm.rules = [
        { id: 'a', action: 'model.invoke', match: {}, effect: 'require_approval' },
        { id: 'b', action: 'tool.invoke', match: {}, effect: 'deny', approverRole: 'approver' },
        { id: 'c', action: 'tool.invoke', match: {}, effect: 'require_approval', approverRole: 'approver' },
      ];
      expect(errors(fm)).toEqual([
        { path: '/rules/0/effect', message: 'require_approval is only supported for tool.invoke in V1', severity: 'error' },
        { path: '/rules/1/approverRole', message: 'approverRole only applies to require_approval rules', severity: 'error' },
      ]);
    });

    it('warns when an expiring exception has no reference', () => {
      const fm = base();
      fm.rules[0].expiresAt = '2027-01-01T00:00:00Z';
      expect(warnings(fm)).toEqual([{ path: '/rules/0/exceptionReference', message: 'expiring exceptions should cite an exception reference', severity: 'warning' }]);
      fm.rules[0].exceptionReference = 'EXC-1';
      expect(validateFrontMatter(fm).issues).toEqual([]);
    });
  });

  describe('ToolCatalogue', () => {
    const base = () => frontMatterOf('config/defaults/tools.md');
    const ses = (over: Record<string, unknown> = {}) => ({
      id: 'mail',
      name: 'Mail',
      adapter: 'ses-email',
      adapterVersion: 1,
      capability: 'external_email',
      inputSchemaRef: 'email-input',
      timeoutMs: 1000,
      risk: 'high',
      stages: ['production'],
      enabled: true,
      idempotent: false,
      ...over,
    });

    it('rejects duplicate tool ids and unknown input schemas', () => {
      const fm = base();
      fm.tools.push({ ...fm.tools[1] });
      fm.tools[0].inputSchemaRef = 'no-such-schema';
      expect(msgs(errors(fm))).toEqual(['duplicate tool id "draft-email"', 'unknown input schema "no-such-schema"']);
    });

    it('enforces adapter capability classification', () => {
      const fm = base();
      fm.tools[1].capability = 'read_only';
      expect(errors(fm)).toEqual([{ path: '/tools/1/capability', message: 'adapter draft-outbox must be classified as draft_write or system_of_record_write', severity: 'error' }]);
    });

    it('requires sender, approval and an allowlist for real email', () => {
      const fm = base();
      fm.tools = [ses()];
      expect(msgs(errors(fm))).toEqual([
        'ses-email requires a fixed verified sender address',
        'real outbound email requires an approval configuration',
        'ses-email requires an allowlist of recipient addresses or @domains',
      ]);
      fm.tools = [ses({ allowedResourceIds: [] })];
      expect(msgs(errors(fm))).toContain('ses-email requires an allowlist of recipient addresses or @domains');
      fm.tools = [ses({ sender: 'noreply@example.org', approval: { approverRole: 'approver' }, allowedResourceIds: ['@example.org'] })];
      expect(errors(fm)).toEqual([]);
    });

    it('requires a fixture set for fixture-read tools', () => {
      const fm = base();
      delete fm.tools[0].fixtureSet;
      expect(errors(fm)).toEqual([{ path: '/tools/0/fixtureSet', message: 'fixture-read requires a fixtureSet', severity: 'error' }]);
    });

    it('keeps connector secrets out of sandbox', () => {
      const fm = base();
      fm.tools[1].secretArn = 'arn:aws:secretsmanager:us-east-1:123456789012:secret:conn-AbCdEf';
      expect(errors(fm)).toEqual([{ path: '/tools/1/secretArn', message: 'tools with connector secrets cannot be available in sandbox', severity: 'error' }]);
      fm.tools[1].stages = ['production'];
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

    it('warns when the administrator can approve actions or validate benefits', () => {
      for (const perm of ['approvals.decide', 'benefits.validate']) {
        const fm = base();
        fm.roles.find((r: { id: string }) => r.id === 'administrator').permissions.push(perm);
        expect(warnings(fm)).toEqual([{ path: '/roles/6/permissions', message: 'administrator role should not approve outbound actions or validate benefits', severity: 'warning' }]);
      }
    });
  });

  describe('Budgets', () => {
    it('warns when unconfirmed and rejects duplicate budget ids', () => {
      const fm = frontMatterOf('config/defaults/budgets.md');
      expect(msgs(warnings(fm))).toEqual(['budgets not confirmed: live inference stays blocked until an administrator confirms amounts']);
      fm.confirmedByAdministrator = true;
      fm.budgets.push({ ...fm.budgets[0] });
      expect(validateFrontMatter(fm).issues).toEqual([{ path: '/budgets', message: 'duplicate budget id "standard-agent"', severity: 'error' }]);
    });

    it('accepts a document without named budgets', () => {
      const fm = frontMatterOf('config/defaults/budgets.md');
      fm.confirmedByAdministrator = true;
      delete fm.budgets;
      expect(validateFrontMatter(fm).issues).toEqual([]);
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
      fm.widgets = [{ type: 'bar', metrics: ['model_cost_usd'], groupBy: 'reason', title: 'x' }];
      expect(errors(fm)).toEqual([{ path: '/widgets/0/groupBy', message: 'metric model_cost_usd cannot be grouped by reason', severity: 'error' }]);
    });
  });

  describe('EvaluationTemplate', () => {
    it('rejects duplicate cases and unknown required cases', () => {
      const fm = frontMatterOf('config/defaults/evaluation-template.md');
      fm.cases.push({ ...fm.cases[0] });
      fm.acceptance.requiredCaseIds.push('ghost-case');
      expect(errors(fm)).toEqual([
        { path: '/cases', message: 'duplicate case id "schema-valid-summary"', severity: 'error' },
        { path: '/acceptance/requiredCaseIds', message: 'unknown case "ghost-case"', severity: 'error' },
      ]);
    });

    it('accepts a template without required case ids', () => {
      const fm = frontMatterOf('config/defaults/evaluation-template.md');
      delete fm.acceptance.requiredCaseIds;
      expect(errors(fm)).toEqual([]);
    });
  });

  describe('AgentPermissions', () => {
    const base = () => frontMatterOf('config/defaults/permissions/invoice-review-permissions.md');
    it('accepts grants whose resources match the capability service', () => {
      const fm = base();
      fm.grants = [
        { capability: 's3-read', mode: 'direct', stages: ['production'], resources: ['arn:aws:s3:::invoices-bucket/inbox/'] },
        { capability: 'dynamodb-read', mode: 'direct', stages: ['production'], resources: ['arn:aws:dynamodb:us-east-1:123456789012:table/Invoices'] },
        { capability: 'sqs-consume', mode: 'direct', stages: ['sandbox', 'production'], resources: ['arn:aws:sqs:us-east-1:123456789012:invoices'] },
      ];
      expect(errors(fm)).toEqual([]);
    });

    it('rejects wildcards and resources of the wrong service', () => {
      const fm = base();
      fm.grants = [{ capability: 's3-read', mode: 'direct', stages: ['production'], resources: ['arn:aws:s3:::bucket/*', 'arn:aws:dynamodb:us-east-1:123456789012:table/T'] }];
      const issues = errors(fm);
      expect(issues).toContainEqual({ path: '/grants/0/resources/0', message: 'wildcard resources are not permitted', severity: 'error' });
      expect(issues).toContainEqual({ path: '/grants/0/resources/1', message: 's3-read requires s3 resource ARNs', severity: 'error' });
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

    it('requires an explicit fallback when fallback is allowed', () => {
      const fm = base();
      fm.model.fallback = null;
      expect(errors(fm)).toEqual([{ path: '/model/fallback', message: 'allowFallback requires an explicitly configured fallback model', severity: 'error' }]);
      fm.model.allowFallback = false;
      expect(errors(fm)).toEqual([]);
    });
  });

  it('PermissionsBoundary: must allow the ACP agent API', () => {
    const fm = frontMatterOf('config/defaults/permissions-boundary.md');
    fm.allowedCapabilities = fm.allowedCapabilities.filter((c: string) => c !== 'acp-agent-api');
    expect(errors(fm)).toEqual([{ path: '/allowedCapabilities', message: 'boundary must allow acp-agent-api', severity: 'error' }]);
  });

  it('AgentCard: warns when an IAM-managed agent has no permissions document', () => {
    const fm = frontMatterOf('config/defaults/agent-card-template.md');
    expect(validateFrontMatter(fm).issues).toEqual([]);
    delete fm.permissionsRef;
    expect(validateFrontMatter(fm).issues).toEqual([{ path: '/permissionsRef', message: 'iam-managed agents should reference a permissions document', severity: 'warning' }]);
    fm.accessProfile = 'registered';
    expect(validateFrontMatter(fm).issues).toEqual([]);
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
    const r = validateMarkdown(md(frontMatterOf('config/defaults/budgets.md')));
    expect(r.valid).toBe(true);
    expect(r.document!.docId).toBe('budgets');
    expect(r.document!.issues).toEqual(r.issues);
    expect(r.issues.map((i) => i.severity)).toEqual(['warning']);
  });

  it('builds instance doc ids and Release ids from agentId@version', () => {
    expect(validateMarkdown(md(frontMatterOf('config/defaults/policy-baseline.md'))).document!.docId).toBe('policy.enterprise-baseline');
    const release = validateMarkdown(md(frontMatterOf('config/templates/release.md')));
    expect(release.valid).toBe(true);
    const fm = release.document!.data as { agentId: string; version: string };
    expect(release.document!.docId).toBe(`release.${fm.agentId}@${fm.version}`);
  });

  it('is invalid when semantic errors are present', () => {
    const fm = frontMatterOf('config/defaults/permissions-boundary.md');
    fm.allowedCapabilities = ['logs-write'];
    const r = validateMarkdown(md(fm));
    expect(r.valid).toBe(false);
    expect(r.document).toBeUndefined();
  });
});

describe('validateToolInput', () => {
  it('reports unknown schema refs', () => {
    expect(validateToolInput('nope', {})).toEqual([{ path: '/', message: 'unknown input schema nope', severity: 'error' }]);
  });

  it('reports schema violations with instance paths', () => {
    const issues = validateToolInput('email-input', { recipient: 5, subject: 's', body: 'b' });
    expect(issues.some((i) => i.path === '/recipient' && i.severity === 'error')).toBe(true);
  });
});
