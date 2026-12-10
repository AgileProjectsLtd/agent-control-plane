// SPDX-License-Identifier: Apache-2.0
// The demo's content files (config/example): a made-up organisation, its people, its use-case cards, the ranges its
// made-up monthly figures fall in, and what has happened to each use case. Nothing here is read from a real system.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfigDirectory } from '@acp/config';
import {
  AWS_AGENT_KEY_REGEX,
  AWS_AGENT_KINDS,
  AWS_REGION_REGEX,
  BUILTIN_ROLES,
  DEMO_ROLES,
  EXCEPTION_RULES,
  LIMITS,
  type AwsAgentKind,
  type AwsCostLine,
  type BenefitType,
  type BudgetsDocument,
  type BuiltinRole,
  type OrganisationDocument,
  type RuleId,
  type RulesDocument,
  type ScenarioProfileDocument,
  type UseCaseCardDocument,
} from '@acp/contracts';

/** A fictional member of the demo workspace. The six `demo-<role>` people are the ones a visitor can act as. */
export interface Person {
  userId: string;
  displayName: string;
  title?: string;
  email: string;
  roles: BuiltinRole[];
}

/** One thing that happened to a use case, `daysAgo` days before the workspace is built, done by one of the people. */
export type SeedStep = { daysAgo: number; by: string } & (
  | { do: 'register'; alreadyInUse?: boolean }
  | { do: 'assess' | 'go-live' | 'resume' | 'retire' | 'review' }
  | { do: 'request-approval'; comment?: string }
  | { do: 'request-exception'; ruleId: RuleId; comment?: string }
  /** Signs the use case's oldest open request that is waiting for one of this person's roles. */
  | { do: 'sign'; decision?: 'approve' | 'reject'; comment?: string }
  | { do: 'pause'; reason: string }
);

export interface SeedBenefit {
  useCaseId: string;
  type: BenefitType;
  /** The benefit's period starts on the first day of the month this many months back and runs for `months` whole months. */
  startMonthsAgo: number;
  months: number;
  quantity: number;
  unit: string;
  unitValueMicros: number | null;
  marginPercent?: number;
  evidence: string;
  assumptions: string;
  attributionRef: string;
  createdBy: string;
  createdDaysAgo: number;
  state: 'claimed' | 'validated' | 'realised' | 'rejected' | 'correction_requested';
  decidedBy?: string;
  decidedDaysAgo?: number;
  realisedDaysAgo?: number;
  comment?: string;
}

export interface SeedPlan {
  workspace: { founder: string; createdDaysAgo: number; settingsDaysAgo: number; budgetsDaysAgo: number };
  useCases: Array<{ id: string; steps: SeedStep[] }>;
  /** Use cases whose monthly figures stop before the current month (paused or retired ones). */
  activity?: Record<string, { endsMonthsAgo: number }>;
  benefits: SeedBenefit[];
}

/**
 * A made-up AI agent in the demo's simulated AWS account. One with `useCaseId` is linked to that entry
 * by `linkedBy` when the demo is built; one without is found and not in the list.
 */
export interface DemoAwsAgent {
  kind: AwsAgentKind;
  resourceId: string;
  name: string;
  status: string;
  /** Uses the simulated account reports for any month. */
  monthlyUses?: number;
  /** Made-up lines of an estimated cost at AWS, reported for any month. Shown as simulated. */
  monthlyCost?: AwsCostLine[];
  aliases?: Array<{ id: string; name: string; accepting: boolean }>;
  useCaseId?: string;
  linkedBy?: string;
}
export interface DemoAwsAgents {
  region: string;
  agents: DemoAwsAgent[];
}

/** Everything the demo is built from. Plain data: the Lambda bundle embeds it as JSON. */
export interface DemoContent {
  organisation: OrganisationDocument;
  rules: RulesDocument;
  budgets: BudgetsDocument;
  cards: Array<{ card: UseCaseCardDocument; notes: string }>;
  profiles: ScenarioProfileDocument[];
  people: Person[];
  seed: SeedPlan;
  /** The simulated AWS account. Absent: the demo has no connection, and every entry is declared. */
  awsAgents?: DemoAwsAgents;
}

export const personaId = (role: string) => `demo-${role}`;

/** Loads and checks the demo content directory. Throws, naming every problem, if anything does not fit together. */
export function loadDemoContent(dir: string): DemoContent {
  const loaded = loadConfigDirectory(dir);
  if (loaded.errors.length) throw new Error(`invalid demo content: ${loaded.errors.map((e) => `${e.file}: ${e.issues.map((i) => `${i.path} ${i.message}`).join('; ')}`).join(' | ')}`);
  const data = <T>(docId: string): T => {
    const doc = loaded.documents.get(docId);
    if (!doc) throw new Error(`invalid demo content: ${docId}.md is missing`);
    return doc.data as unknown as T;
  };
  const content: DemoContent = {
    organisation: data<OrganisationDocument>('organisation'),
    rules: data<RulesDocument>('rules'),
    budgets: data<BudgetsDocument>('budgets'),
    cards: [...loaded.templates.values()].map((d) => ({ card: d.data as unknown as UseCaseCardDocument, notes: d.body.trim() })),
    profiles: [...loaded.documents.values()].filter((d) => d.kind === 'ScenarioProfile').map((d) => d.data as unknown as ScenarioProfileDocument),
    people: JSON.parse(readFileSync(join(dir, 'people.json'), 'utf8')) as Person[],
    seed: JSON.parse(readFileSync(join(dir, 'seed.json'), 'utf8')) as SeedPlan,
    ...(existsSync(join(dir, 'aws-agents.json')) ? { awsAgents: JSON.parse(readFileSync(join(dir, 'aws-agents.json'), 'utf8')) as DemoAwsAgents } : {}),
  };
  const problems = checkDemoContent(content);
  if (problems.length) throw new Error(`invalid demo content: ${problems.join(' | ')}`);
  return content;
}

const wholeDays = (n: unknown) => Number.isInteger(n) && (n as number) >= 1;

/** Cross-checks the content: every reference points at something that exists and every timeline can happen. */
export function checkDemoContent(c: DemoContent): string[] {
  const problems: string[] = [];
  const bad = (m: string) => problems.push(m);
  const duplicates = (values: string[]) => [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];

  // People: everyone is fictional (reserved .example addresses) and there is exactly one person to act as per role.
  const people = new Map(c.people.map((p) => [p.userId, p]));
  for (const d of duplicates(c.people.map((p) => p.userId))) bad(`people.json: ${d} appears twice`);
  for (const d of duplicates(c.people.map((p) => p.email.toLowerCase()))) bad(`people.json: the address ${d} appears twice`);
  for (const p of c.people) {
    if (!/^[a-z0-9.-]+@[a-z0-9-]+\.example$/.test(p.email)) bad(`people.json: ${p.userId} needs a lower-case address ending in .example`);
    if (!p.displayName?.trim()) bad(`people.json: ${p.userId} needs a name`);
    if (!Array.isArray(p.roles) || p.roles.length === 0 || p.roles.some((r) => !BUILTIN_ROLES.includes(r))) bad(`people.json: ${p.userId} needs roles from ${BUILTIN_ROLES.join(', ')}`);
  }
  for (const role of DEMO_ROLES) {
    const p = people.get(personaId(role));
    if (!p) bad(`people.json: ${personaId(role)} is missing`);
    else if (p.roles.length !== 1 || p.roles[0] !== role) bad(`people.json: ${personaId(role)} must hold the role ${role} and no other`);
  }
  const founder = people.get(c.seed.workspace?.founder);
  if (!founder?.roles.includes('administrator')) bad('seed.json: workspace.founder must be a person who is an administrator');
  for (const k of ['createdDaysAgo', 'settingsDaysAgo', 'budgetsDaysAgo'] as const) if (!wholeDays(c.seed.workspace?.[k])) bad(`seed.json: workspace.${k} must be a whole number of days, 1 or more`);

  // Cards.
  const units = new Set(c.organisation.businessUnits.map((b) => b.id));
  const cards = new Map(c.cards.map((x) => [x.card.id, x.card]));
  const emails = new Set(c.people.map((p) => p.email));
  for (const card of cards.values()) {
    if (!units.has(card.businessUnitId)) bad(`use-cases/${card.id}.md: unknown business unit ${card.businessUnitId}`);
    if (card.ownerEmail && !emails.has(card.ownerEmail)) bad(`use-cases/${card.id}.md: the owner ${card.ownerEmail} is not in people.json`);
  }

  // Scenario profiles and budgets point at cards.
  for (const d of duplicates(c.profiles.map((p) => p.useCaseId))) bad(`scenarios: more than one profile for ${d}`);
  for (const p of c.profiles) {
    if (!cards.has(p.useCaseId)) bad(`scenarios/${p.id}.md: no use case called ${p.useCaseId}`);
    const ends = c.seed.activity?.[p.useCaseId]?.endsMonthsAgo ?? 0;
    if (!Number.isInteger(ends) || ends < 0 || ends + p.months - 1 > LIMITS.reportMonths) bad(`scenarios/${p.id}.md: its months reach further back than the ${LIMITS.reportMonths} months that can be recorded`);
  }
  for (const id of Object.keys(c.seed.activity ?? {})) if (!c.profiles.some((p) => p.useCaseId === id)) bad(`seed.json: activity names ${id}, which has no scenario profile`);
  for (const b of c.budgets.useCases ?? []) if (!cards.has(b.useCaseId)) bad(`budgets.md: no use case called ${b.useCaseId}`);

  // Timelines: one per card, starting with its registration, oldest step first.
  for (const d of duplicates(c.seed.useCases.map((u) => u.id))) bad(`seed.json: ${d} appears twice`);
  for (const id of cards.keys()) if (!c.seed.useCases.some((u) => u.id === id)) bad(`seed.json: no steps for ${id}`);
  const registeredDaysAgo = new Map<string, number>();
  for (const u of c.seed.useCases) {
    if (!cards.has(u.id)) bad(`seed.json: no use case called ${u.id}`);
    if (u.steps[0]?.do !== 'register' || u.steps.filter((s) => s.do === 'register').length !== 1) bad(`seed.json: ${u.id} must start with exactly one register step`);
    registeredDaysAgo.set(u.id, u.steps[0]?.daysAgo ?? 0);
    u.steps.forEach((s, i) => {
      if (!wholeDays(s.daysAgo)) bad(`seed.json: ${u.id} step ${i + 1} needs daysAgo of 1 or more`);
      if (i > 0 && s.daysAgo > u.steps[i - 1]!.daysAgo) bad(`seed.json: ${u.id} step ${i + 1} happens before the step in front of it`);
      if (s.daysAgo >= c.seed.workspace?.createdDaysAgo) bad(`seed.json: ${u.id} step ${i + 1} happens before the workspace exists`);
      if (!people.has(s.by)) bad(`seed.json: ${u.id} step ${i + 1} is done by ${s.by}, who is not in people.json`);
      if (s.do === 'request-exception' && !EXCEPTION_RULES.includes(s.ruleId)) bad(`seed.json: ${u.id} asks for an exception to ${String(s.ruleId)}, which cannot have one`);
    });
  }
  for (const b of c.budgets.useCases ?? []) {
    if ((registeredDaysAgo.get(b.useCaseId) ?? 0) <= c.seed.workspace?.budgetsDaysAgo) bad(`budgets.md: ${b.useCaseId} is registered after the budgets are set`);
  }

  // Benefits.
  for (const d of duplicates(c.seed.benefits.map((b) => b.attributionRef))) bad(`seed.json: benefit reference ${d} appears twice`);
  for (const b of c.seed.benefits) {
    const at = `seed.json: benefit ${b.attributionRef}`;
    if (!cards.has(b.useCaseId)) bad(`${at}: no use case called ${b.useCaseId}`);
    if (!people.has(b.createdBy)) bad(`${at}: ${b.createdBy} is not in people.json`);
    if (!wholeDays(b.createdDaysAgo) || b.createdDaysAgo >= (registeredDaysAgo.get(b.useCaseId) ?? 0)) bad(`${at}: it must be entered after its use case is registered`);
    if (!Number.isInteger(b.months) || b.months < 1 || !Number.isInteger(b.startMonthsAgo) || b.startMonthsAgo < b.months - 1) bad(`${at}: its period must be whole months that have started`);
    if (b.state === 'claimed') continue;
    const decider = people.get(b.decidedBy ?? '');
    if (!decider?.roles.includes('cfo') || b.decidedBy === b.createdBy) bad(`${at}: it must be decided by a Finance lead other than the person who entered it`);
    if (!wholeDays(b.decidedDaysAgo) || b.decidedDaysAgo! > b.createdDaysAgo) bad(`${at}: it must be decided after it is entered`);
    if (b.state === 'realised' && (!wholeDays(b.realisedDaysAgo) || b.realisedDaysAgo! > b.decidedDaysAgo!)) bad(`${at}: it must be confirmed as realised after it is validated`);
    if ((b.state === 'rejected' || b.state === 'correction_requested') && !b.comment) bad(`${at}: say why it was sent back`);
  }
  if (c.awsAgents) {
    const file = 'aws-agents.json';
    if (!AWS_REGION_REGEX.test(c.awsAgents.region ?? '')) bad(`${file}: region must be an AWS region code`);
    if (!Array.isArray(c.awsAgents.agents)) bad(`${file}: agents must be a list`);
    const keys = (c.awsAgents.agents ?? []).map((a) => `${a.kind}:${c.awsAgents!.region}:${a.resourceId}`);
    for (const d of duplicates(keys)) bad(`${file}: ${d} appears twice`);
    for (const d of duplicates((c.awsAgents.agents ?? []).flatMap((a) => (a.useCaseId ? [a.useCaseId] : [])))) bad(`${file}: ${d} is linked to two agents`);
    (c.awsAgents.agents ?? []).forEach((a, i) => {
      const at = `${file}: agent ${i + 1}`;
      if (!AWS_AGENT_KINDS.includes(a.kind) || !AWS_AGENT_KEY_REGEX.test(keys[i]!)) bad(`${at} needs a kind and an id AWS could have given it`);
      if (!a.name?.trim() || !a.status?.trim()) bad(`${at} needs a name and a status`);
      if (a.monthlyUses !== undefined && (!Number.isInteger(a.monthlyUses) || a.monthlyUses < 0)) bad(`${at}: monthlyUses must be a whole number`);
      for (const [n, l] of (a.monthlyCost ?? []).entries()) {
        const tokens = l.unit === 'input-tokens' || l.unit === 'output-tokens';
        if (!tokens && l.unit !== 'vcpu-hours' && l.unit !== 'gb-hours') bad(`${at}: cost line ${n + 1} needs a unit`);
        if (tokens !== (a.kind === 'bedrock-agent') || tokens !== Boolean(l.model)) bad(`${at}: cost line ${n + 1}: a Bedrock agent is counted in tokens of a named model, a runtime in hours`);
        if (typeof l.quantity !== 'number' || !(l.quantity >= 0)) bad(`${at}: cost line ${n + 1} needs a quantity`);
        if ((l.usdMicros === undefined) === (l.unpriced === undefined) || (l.usdMicros !== undefined && (!Number.isSafeInteger(l.usdMicros) || l.usdMicros < 0 || !l.pricedAs))) bad(`${at}: cost line ${n + 1} needs either a figure and what it was priced as, or the reason it has none`);
      }
      if (a.kind === 'bedrock-agent' && !a.aliases?.length) bad(`${at}: a Bedrock agent needs at least one alias`);
      if (!a.useCaseId) return;
      if (!cards.has(a.useCaseId)) bad(`${at}: no use case called ${a.useCaseId}`);
      if (!people.get(a.linkedBy ?? '')?.roles.some((r) => r === 'cto' || r === 'administrator')) bad(`${at}: it must be linked by the IT lead or an administrator`);
      const last = c.seed.useCases.find((u) => u.id === a.useCaseId)?.steps.at(-1)?.do;
      if (last === 'retire') bad(`${at}: ${a.useCaseId} is retired, and a retired use case takes no link`);
    });
  }
  return problems;
}
