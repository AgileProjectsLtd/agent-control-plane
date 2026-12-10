// SPDX-License-Identifier: Apache-2.0
// The demo content files: each one is valid, they fit together, and nothing in them could be taken for real data.
import { mkdtempSync, cpSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { validateMarkdown } from '@acp/config';
import { BUILTIN_ROLES, DEMO_ROLES, USE_CASE_TYPES } from '@acp/contracts';
import { checkDemoContent, loadDemoContent, personaId, type DemoContent } from '../src/index';
import { CONTENT_DIR, content } from './helpers';

const copy = (): DemoContent => structuredClone(content());
const problemsAfter = (change: (c: DemoContent) => void) => {
  const c = copy();
  change(c);
  return checkDemoContent(c).join('\n');
};

describe('demo content files', () => {
  it('every Markdown file is a valid document of the kind its directory holds', () => {
    for (const [dir, kind] of [['use-cases', 'UseCaseCard'], ['scenarios', 'ScenarioProfile']] as const) {
      const files = readdirSync(join(CONTENT_DIR, dir)).filter((f) => f.endsWith('.md'));
      expect(files.length).toBeGreaterThan(5);
      for (const f of files) {
        const r = validateMarkdown(readFileSync(join(CONTENT_DIR, dir, f), 'utf8'));
        expect(r.issues.filter((i) => i.severity === 'error'), `${dir}/${f}`).toEqual([]);
        expect(r.document!.kind, `${dir}/${f}`).toBe(kind);
        expect(`${(r.document!.data as { id: string }).id}.md`, `${dir}/${f} is named after its id`).toBe(f);
      }
    }
    for (const [f, kind] of [['organisation.md', 'Organisation'], ['rules.md', 'Rules'], ['budgets.md', 'Budgets']] as const) {
      expect(validateMarkdown(readFileSync(join(CONTENT_DIR, f), 'utf8')).document!.kind).toBe(kind);
    }
  });

  it('loads as a made-up Australian veterinary group and fits together', () => {
    const c = content();
    expect(checkDemoContent(c)).toEqual([]);
    expect(c.organisation).toMatchObject({ name: 'Wattlebrook Veterinary Group', currency: 'AUD' });
    expect(c.organisation.businessUnits.map((b) => b.name)).toEqual(['Animal hospitals', 'Clinics', 'Laboratory', 'Corporate services']);
    expect(c.cards.length).toBeGreaterThanOrEqual(12);
  });

  it('has unique ids, a card for every scenario and steps for every card', () => {
    const c = content();
    const ids = c.cards.map((x) => x.card.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of c.profiles) {
      expect(ids, `scenario ${p.id}`).toContain(p.useCaseId);
      expect(p.id).toBe(p.useCaseId);
    }
    expect(new Set(c.profiles.map((p) => p.useCaseId)).size).toBe(c.profiles.length);
    expect(c.seed.useCases.map((u) => u.id).sort()).toEqual([...ids].sort());
    expect(new Set(c.seed.benefits.map((b) => b.attributionRef)).size).toBe(c.seed.benefits.length);
  });

  it('covers every kind of use case and uses real product names only where they are household names', () => {
    const c = content();
    expect(new Set(c.cards.map((x) => x.card.type))).toEqual(new Set(USE_CASE_TYPES));
    const real = c.cards.filter((x) => ['Microsoft', 'OpenAI'].includes(x.card.provider)).map((x) => x.card.product);
    expect(real.sort()).toEqual(['ChatGPT', 'Microsoft 365 Copilot']);
    for (const { card } of c.cards) expect(card.tags, card.id).toEqual(expect.arrayContaining(['demo', 'fictional']));
  });

  it('has one fictional person to act as for each role, and only reserved example addresses', () => {
    const c = content();
    expect(DEMO_ROLES).toEqual(BUILTIN_ROLES);
    for (const role of DEMO_ROLES) expect(c.people.find((p) => p.userId === personaId(role))?.roles, role).toEqual([role]);
    for (const p of c.people) expect(p.email, p.userId).toMatch(/@wattlebrook\.example$/);
    const text = JSON.stringify(c);
    expect(text.match(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+/g)!.every((e) => e.endsWith('@wattlebrook.example'))).toBe(true);
    // Card owners are members of the workspace, and the "Use-case owner" persona owns some of them.
    const owned = c.cards.filter((x) => x.card.ownerEmail === c.people.find((p) => p.userId === 'demo-owner')!.email);
    expect(owned.length).toBeGreaterThanOrEqual(2);
    expect(c.cards.filter((x) => !x.card.ownerEmail).map((x) => x.card.id)).toEqual(['online-translation']);
  });

  it('is plain data, so the Lambda bundle can embed it as JSON', () => {
    expect(JSON.parse(JSON.stringify(content()))).toEqual(content());
  });
});

describe('checkDemoContent', () => {
  it.each([
    ['a scenario without a card', (c: DemoContent) => void (c.profiles[0]!.useCaseId = 'no-such-thing'), 'no use case called no-such-thing'],
    ['two scenarios for one card', (c: DemoContent) => void c.profiles.push({ ...c.profiles[0]! }), 'more than one profile'],
    ['a scenario reaching too far back', (c: DemoContent) => void (c.profiles[0]!.months = 24, (c.seed.activity = { [c.profiles[0]!.useCaseId]: { endsMonthsAgo: 2 } })), 'reach further back'],
    ['activity for a use case with no scenario', (c: DemoContent) => void (c.seed.activity = { 'staff-policy-assistant': { endsMonthsAgo: 1 } }), 'has no scenario profile'],
    ['a card in an unknown business unit', (c: DemoContent) => void (c.cards[0]!.card.businessUnitId = 'marketing'), 'unknown business unit marketing'],
    ['a card owned by a stranger', (c: DemoContent) => void (c.cards[0]!.card.ownerEmail = 'someone@wattlebrook.example'), 'is not in people.json'],
    ['a budget for an unknown use case', (c: DemoContent) => void c.budgets.useCases!.push({ useCaseId: 'ghost', monthlyLimitMicros: 1 }), 'budgets.md: no use case called ghost'],
    ['a missing persona', (c: DemoContent) => void (c.people = c.people.filter((p) => p.userId !== 'demo-cfo')), 'demo-cfo is missing'],
    ['a persona with a second role', (c: DemoContent) => void c.people.find((p) => p.userId === 'demo-ceo')!.roles.push('administrator'), 'must hold the role ceo and no other'],
    ['a real-looking address', (c: DemoContent) => void (c.people[0]!.email = 'helen@wattlebrook.invalid'), 'ending in .example'],
    ['a duplicated person', (c: DemoContent) => void c.people.push({ ...c.people[0]! }), 'appears twice'],
    ['an unknown role', (c: DemoContent) => void (c.people[6]!.roles = ['auditor' as never]), 'needs roles from'],
    ['a founder who is not an administrator', (c: DemoContent) => void (c.seed.workspace.founder = 'demo-ceo'), 'must be a person who is an administrator'],
    ['a card with no steps', (c: DemoContent) => void c.seed.useCases.pop(), 'no steps for'],
    ['steps for an unknown card', (c: DemoContent) => void c.seed.useCases.push({ id: 'ghost', steps: [{ do: 'register', daysAgo: 5, by: 'demo-cto' }] }), 'seed.json: no use case called ghost'],
    ['a timeline that does not start with registration', (c: DemoContent) => void c.seed.useCases[0]!.steps.shift(), 'must start with exactly one register step'],
    ['steps out of order', (c: DemoContent) => void (c.seed.useCases[0]!.steps[1]!.daysAgo = 9999), 'happens before the step in front of it'],
    ['a step before the workspace exists', (c: DemoContent) => void (c.seed.useCases[0]!.steps[0]!.daysAgo = 5000), 'happens before the workspace exists'],
    ['a step by a stranger', (c: DemoContent) => void (c.seed.useCases[0]!.steps[0]!.by = 'nobody'), 'who is not in people.json'],
    ['a step in the future', (c: DemoContent) => void (c.seed.useCases[0]!.steps.at(-1)!.daysAgo = 0), 'needs daysAgo of 1 or more'],
    ['a benefit validated by its author', (c: DemoContent) => void (c.seed.benefits.find((b) => b.state === 'validated')!.decidedBy = c.seed.benefits.find((b) => b.state === 'validated')!.createdBy), 'decided by a Finance lead other than'],
    ['a benefit decided before it was entered', (c: DemoContent) => void (c.seed.benefits.find((b) => b.state === 'validated')!.decidedDaysAgo = 400), 'decided after it is entered'],
    ['a benefit realised before it was validated', (c: DemoContent) => void (c.seed.benefits.find((b) => b.state === 'realised')!.realisedDaysAgo = 400), 'confirmed as realised after'],
    ['a benefit entered before its use case exists', (c: DemoContent) => void (c.seed.benefits[0]!.createdDaysAgo = 5000), 'entered after its use case is registered'],
    ['a benefit sent back without a reason', (c: DemoContent) => void delete c.seed.benefits.find((b) => b.state === 'correction_requested')!.comment, 'say why it was sent back'],
    ['a reused benefit reference', (c: DemoContent) => void (c.seed.benefits[1]!.attributionRef = c.seed.benefits[0]!.attributionRef), 'appears twice'],
    ['a budget set before its use case exists', (c: DemoContent) => void (c.seed.workspace.budgetsDaysAgo = 600), 'registered after the budgets are set'],
  ])('reports %s', (_name, change, expected) => {
    expect(problemsAfter(change)).toContain(expected);
  });
});

describe('loadDemoContent', () => {
  const dirs: string[] = [];
  const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-demo-content-'));
    dirs.push(dir);
    cpSync(CONTENT_DIR, dir, { recursive: true });
    return dir;
  };
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('names the file and the problem when a document is invalid', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'use-cases', 'broken.md'), '---\nkind: UseCaseCard\nschemaVersion: 1\nid: broken\n---\n');
    expect(() => loadDemoContent(dir)).toThrow(/invalid demo content: use-cases\/broken\.md/);
  });

  it('refuses a directory with a settings document missing', () => {
    const dir = scratch();
    rmSync(join(dir, 'rules.md'));
    expect(() => loadDemoContent(dir)).toThrow('invalid demo content: rules.md is missing');
  });

  it('refuses content whose parts do not fit together', () => {
    const dir = scratch();
    rmSync(join(dir, 'use-cases', 'website-chatbot-pilot.md'));
    expect(() => loadDemoContent(dir)).toThrow(/no use case called website-chatbot-pilot/);
  });
});
