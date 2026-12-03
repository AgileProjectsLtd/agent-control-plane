// SPDX-License-Identifier: Apache-2.0
// Agents in plain words: how ACP controls an agent, the Agent Card as a document, and what an IAM policy
// allows and denies. Pure functions shared by the forms, the Agent Card and the agent page.
import { ID_PATTERN, type AccessProfile, type AgentCardDocument, type AgentSummary, type IamVerification } from '@acp/contracts';
import { flow, scalar } from './policyText';

// ---------------------------------------------------------------- how an agent is controlled

export interface ControlText {
  /** Whether ACP compiles and verifies the agent's IAM role. */
  managed: boolean;
  /** The choice as a form offers it. */
  label: string;
  /** The value shown on a card or in a table. */
  short: string;
  summary: string;
}

export const CONTROL_ORDER: readonly AccessProfile[] = ['iam-managed', 'restricted-network', 'registered'];
export const CONTROL: Record<AccessProfile, ControlText> = {
  'iam-managed': {
    managed: true,
    label: 'ACP manages its IAM role',
    short: 'IAM managed by ACP',
    summary: 'ACP builds one IAM role per stage that can call only this agent’s approved models, and checks AWS for changes to it.',
  },
  'restricted-network': {
    managed: true,
    label: 'ACP manages its IAM role, and it runs on a private network',
    short: 'IAM managed by ACP · private network',
    summary: 'The same managed role, for an agent you run with no route to the internet. ACP records that claim; it does not collect network evidence.',
  },
  registered: {
    managed: false,
    label: 'Registered only: you manage its permissions',
    short: 'Registered only',
    summary: 'ACP keeps its record, owners and telemetry and decides the requests the agent sends, but builds no role and cannot stop calls made around it.',
  },
};

export const IAM_STATUS: Record<IamVerification, { text: string; tone: 'ok' | 'warn' | 'neutral' }> = {
  verified: { text: 'Role verified on AWS', tone: 'ok' },
  simulated: { text: 'Role simulated, not AWS evidence', tone: 'neutral' },
  unverified: { text: 'Role not yet verified on AWS', tone: 'warn' },
  not_managed: { text: 'IAM not managed by ACP', tone: 'neutral' },
};

type Controlled = Pick<AgentSummary, 'accessProfile' | 'coverage'>;

/**
 * Strength of control, weakest first: registered only, then a managed role by how far it has been checked
 * (not yet, simulated, verified on AWS); a private network ranks just above the same role without one.
 */
export function controlRank(a: Controlled): number {
  if (a.accessProfile === 'registered') return 0;
  const checked = a.coverage.iam === 'verified' ? 2 : a.coverage.iam === 'simulated' ? 1 : 0;
  return 1 + checked * 2 + (a.accessProfile === 'restricted-network' ? 1 : 0);
}

/** The control type and its verification in one phrase, for places with room for a single line. */
export const controlText = (a: Controlled): string => (a.accessProfile === 'registered' ? CONTROL.registered.short : `${CONTROL[a.accessProfile].short} (${IAM_STATUS[a.coverage.iam].text.toLowerCase()})`);

// ---------------------------------------------------------------- the Agent Card as a document

export type AgentCardData = AgentCardDocument;

export const RUNTIME_TEXT: Record<AgentCardData['runtime']['service'], string> = {
  lambda: 'AWS Lambda',
  ecs: 'Amazon ECS',
  agentcore: 'Amazon Bedrock AgentCore',
  other: 'Somewhere else on AWS',
};

export const BENEFIT_TEXT: Record<NonNullable<AgentCardData['benefitMethod']>, string> = {
  realised_cost_saving: 'Realised cost saving',
  capacity_released: 'Capacity released',
  revenue_uplift: 'Revenue uplift',
  avoided_cost: 'Avoided cost',
  working_capital: 'Working capital',
  quality: 'Quality',
  risk: 'Risk reduction',
};

/** A card with nothing decided yet, on the default control type. */
export const blankCard = (): AgentCardData => ({
  kind: 'AgentCard',
  schemaVersion: 1,
  id: '',
  name: '',
  businessUnitId: '',
  risk: 'low',
  purpose: '',
  runtime: { provider: 'aws', service: 'lambda', managedByACP: false },
  accessProfile: 'iam-managed',
  modelRefs: [],
  toolRefs: [],
});

const ID_REGEX = new RegExp(ID_PATTERN);
const OWNER_REGEX = /^[A-Za-z0-9@._+-]{1,128}$/;
const METRIC_REGEX = /^[a-z][a-z0-9_]{0,62}$/;
const TAG_REGEX = /^[a-z0-9][a-z0-9:_-]{0,62}$/;

/** An id made from a name: "Invoice Review (EU)" becomes "invoice-review-eu"; numbered if already taken. */
export function suggestAgentId(name: string, taken: Iterable<string> = []): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '') // "é" is "e" plus an accent: drop the accent, keep the letter
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .replace(/-+$/, '')
      .slice(0, 56)
      .replace(/-+$/, '') || '';
  if (!base) return '';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** What the server would refuse, in the form's own words. `takenIds` only matters for a new agent. */
export function cardProblems(card: AgentCardData, takenIds: Iterable<string> = []): string[] {
  const out: string[] = [];
  if (!card.name.trim()) out.push('Give the agent a name.');
  else if (card.name.length > 200) out.push('The name is longer than 200 characters.');
  if (!card.id) out.push('Give the agent an ID.');
  else if (!ID_REGEX.test(card.id)) out.push('The ID must start with a letter and use only lower-case letters, digits and hyphens (up to 63 characters).');
  else if (new Set(takenIds).has(card.id)) out.push(`Another agent already has the ID “${card.id}”.`);
  if (!card.businessUnitId) out.push('Choose the business unit that owns it.');
  else if (!ID_REGEX.test(card.businessUnitId)) out.push('The business unit must be one of your organisation’s unit IDs (lower-case letters, digits and hyphens).');
  if (!card.purpose.trim()) out.push('Say what the agent is for.');
  else if (card.purpose.length > 2000) out.push('The purpose is longer than 2,000 characters.');
  for (const [label, v] of [['business owner', card.businessOwnerUserId], ['technical owner', card.technicalOwnerUserId]] as const) {
    if (v !== undefined && !OWNER_REGEX.test(v)) out.push(`The ${label} must be a user ID from your directory (letters, digits and @ . _ + -).`);
  }
  if (card.modelRefs.length > 20) out.push('An agent can use at most 20 models.');
  if (card.toolRefs.length > 50) out.push('An agent can use at most 50 tools.');
  for (const [label, refs] of [['Model', card.modelRefs], ['Tool', card.toolRefs]] as const) {
    const bad = refs.filter((r) => !ID_REGEX.test(r));
    if (bad.length) out.push(`${label} IDs use lower-case letters, digits and hyphens: ${bad.join(', ')}.`);
  }
  for (const [label, v] of [['permissions document', card.permissionsRef], ['budget', card.budgetRef], ['evaluation', card.evaluationRef]] as const) {
    if (v !== undefined && !ID_REGEX.test(v)) out.push(`The ${label} must be an ID (lower-case letters, digits and hyphens).`);
  }
  if (card.successMetric !== undefined && !METRIC_REGEX.test(card.successMetric)) out.push('The success metric is a short name in lower case with underscores, such as invoices_matched.');
  const badTags = (card.tags ?? []).filter((t) => !TAG_REGEX.test(t));
  if (badTags.length) out.push(`Tags use lower-case letters, digits, hyphens, underscores and colons: ${badTags.join(', ')}.`);
  if ((card.tags ?? []).length > 20) out.push('An agent can have at most 20 tags.');
  return out;
}

/** Empty optional values are left out of the document instead of being written as blanks. */
export function tidyCard(card: AgentCardData): AgentCardData {
  const out = { ...card, name: card.name.trim(), purpose: card.purpose.trim() } as AgentCardData & Record<string, unknown>;
  for (const k of ['businessOwnerUserId', 'technicalOwnerUserId', 'permissionsRef', 'budgetRef', 'evaluationRef', 'successMetric', 'benefitMethod'] as const) {
    const v = out[k];
    if (v === undefined || (typeof v === 'string' && v.trim() === '')) delete out[k];
    else if (typeof v === 'string') out[k] = v.trim() as never;
  }
  if (!out.tags?.length) delete out.tags;
  return out;
}

const CARD_KEYS = ['kind', 'schemaVersion', 'id', 'name', 'businessUnitId', 'businessOwnerUserId', 'technicalOwnerUserId', 'risk', 'purpose', 'runtime', 'accessProfile', 'permissionsRef', 'modelRefs', 'toolRefs', 'budgetRef', 'evaluationRef', 'successMetric', 'benefitMethod', 'tags'] as const;
const QUOTED: ReadonlySet<string> = new Set(['name', 'purpose']);

/**
 * The Markdown document for an Agent Card: YAML front matter in the layout the shipped cards use, followed
 * by the body unchanged. The server parses and validates it; this only writes it.
 */
export function cardMarkdown(card: AgentCardData, body: string): string {
  const c = tidyCard(card) as unknown as Record<string, unknown>;
  const lines: string[] = ['---'];
  for (const k of CARD_KEYS) {
    const v = c[k];
    if (v === undefined) continue;
    if (k === 'runtime') {
      lines.push('runtime:');
      for (const [rk, rv] of Object.entries(v as Record<string, unknown>)) if (rv !== undefined) lines.push(`  ${scalar(rk)}: ${flow(rv)}`);
    } else lines.push(`${k}: ${QUOTED.has(k) ? JSON.stringify(v) : flow(v)}`);
  }
  for (const [k, v] of Object.entries(c)) if (!(CARD_KEYS as readonly string[]).includes(k) && v !== undefined) lines.push(`${scalar(k)}: ${flow(v)}`);
  lines.push('---');
  const text = body.replace(/\r\n/g, '\n').replace(/\s+$/u, '');
  return `${lines.join('\n')}\n${text ? `${text}\n` : ''}`;
}

/** The free text of a card body: everything except its title line and its Purpose section, which the form owns. */
export function cardNotes(body: string): string {
  const parts = body.replace(/\r\n/g, '\n').split(/^(?=## )/m);
  const head = (parts.shift() ?? '').replace(/^\s*# [^\n]*\n?/, '');
  const rest = parts.filter((section) => !/^## +purpose\s*$/i.test(section.split('\n')[0] ?? ''));
  return [head, ...rest].map((s) => s.trim()).filter(Boolean).join('\n\n');
}

/**
 * A card body: the title and purpose from the form around the free text. Text before the first section stays
 * above the Purpose section and the sections follow it, so `cardNotes` of the result gives the same text back.
 */
export function cardBody(card: Pick<AgentCardData, 'name' | 'purpose'>, notes: string): string {
  const text = notes.replace(/\r\n/g, '\n').trim();
  const firstSection = text.search(/^## /m);
  const intro = (firstSection < 0 ? text : text.slice(0, firstSection)).trim();
  const sections = firstSection < 0 ? '' : text.slice(firstSection).trim();
  return `# ${card.name.trim()}\n\n${intro ? `${intro}\n\n` : ''}## Purpose\n${card.purpose.trim()}\n${sections ? `\n${sections}\n` : ''}`;
}

// ---------------------------------------------------------------- an IAM policy in plain words

interface Statement {
  Sid?: string;
  Effect?: string;
  Action?: string | string[];
  Resource?: string | string[];
  Condition?: Record<string, Record<string, string | string[]>>;
}
export interface PolicyLike {
  Statement?: Statement[];
}

export interface RoleLine {
  text: string;
  /** The exact things the line stands for: resource names, ARNs or actions. */
  items?: string[];
}
export interface RoleSummary {
  allows: RoleLine[];
  denies: RoleLine[];
  /** True when every model call is denied by the model circuit breaker. */
  modelAccessSuspended: boolean;
  /** True when the role allows at least one model. */
  callsModels: boolean;
}

const list = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const afterSlash = (arn: string): string => arn.slice(arn.indexOf('/') + 1);

/** "meridian-70b in us-east-1" from a foundation-model ARN; the ARN itself when it is not one. */
export function modelText(arn: string): string {
  const m = /^arn:[^:]+:bedrock:([^:]*):[^:]*:(foundation-model|inference-profile|application-inference-profile)\/(.+)$/.exec(arn);
  if (!m) return arn;
  const where = m[1] ? ` in ${m[1]}` : ' in any Region of its profile';
  return m[2] === 'foundation-model' ? `${m[3]}${where}` : `inference profile ${m[3]}${where}`;
}

function resourceName(arn: string): string {
  if (/^arn:[^:]+:s3:::/.test(arn)) return arn.replace(/^arn:[^:]+:s3:::/, '');
  if (/:log-group:/.test(arn)) return arn.slice(arn.indexOf(':log-group:') + ':log-group:'.length).replace(/:\*$/, '');
  return arn.includes('/') ? afterSlash(arn) : (arn.split(':').pop() ?? arn);
}

const GRANT_TEXT: Array<[test: RegExp, text: string]> = [
  [/^s3:/, 'Read objects in these S3 buckets'],
  [/^dynamodb:/, 'Read items from these DynamoDB tables'],
  [/^sqs:/, 'Receive and delete messages on these SQS queues'],
];

const DENY_TEXT: Record<string, string> = {
  DenyDirectInference:
    'Never use other inference paths: batch inference, Bedrock agents and flows, knowledge-base generation, new inference profiles, changes to invocation logging, Bedrock API keys, the OpenAI-compatible endpoint, AgentCore or SageMaker endpoints',
  DenyAsyncInference: 'Never invoke a model asynchronously',
  DenyEscalationAndMediatedServices: 'Never change IAM or assume another role, send email through SES, change its own code, invoke other functions, start other workloads, or use KMS keys, Organizations or Marketplace',
  DenyAcpInternalState: 'Never read or change Agent Control Plane’s own tables, buckets, queues and secrets',
};

/** What an IAM policy compiled by ACP allows and denies. Statements it does not recognise are listed as they are. */
export function describePolicy(policy: PolicyLike | undefined): RoleSummary {
  const allows: RoleLine[] = [];
  const denies: RoleLine[] = [];
  let modelAccessSuspended = false;
  let callsModels = false;
  const unique = (xs: string[]) => [...new Set(xs)];
  for (const st of policy?.Statement ?? []) {
    const sid = st.Sid ?? '';
    const actions = list(st.Action);
    const resources = list(st.Resource);
    if (st.Effect === 'Deny') {
      if (sid === 'ModelCircuitBreaker') {
        modelAccessSuspended = true;
        denies.unshift({ text: 'Model access is suspended: every model call is denied until the circuit breaker is reset' });
      } else denies.push({ text: DENY_TEXT[sid] ?? `Deny ${actions.join(', ')}`, items: DENY_TEXT[sid] ? actions : resources.filter((r) => r !== '*') });
      continue;
    }
    if (st.Effect !== 'Allow') continue;
    if (sid === 'AcpAgentApi') allows.push({ text: 'Call Agent Control Plane’s agent API: ask for permits, send tool requests and report its runs' });
    else if (sid === 'OwnLogs') allows.push({ text: 'Write its own logs', items: unique(resources.map(resourceName)) });
    else if (sid === 'ApprovedModels') {
      callsModels = true;
      allows.push({ text: 'Call these approved models', items: resources.map(modelText) });
    } else if (/^ApprovedModelProfile\d+$/.test(sid)) {
      callsModels = true;
      allows.push({ text: 'Call this approved inference profile', items: resources.map(modelText) });
    } else if (/^ApprovedModelViaProfile\d+$/.test(sid)) {
      const profile = list(st.Condition?.StringEquals?.['bedrock:InferenceProfileArn'])[0];
      allows.push({ text: `Call these models only through ${profile ? modelText(profile) : 'their inference profile'}`, items: resources.map(modelText) });
    } else if (sid === 'ApprovedModelsDefaultProject') allows.push({ text: 'Use the account’s default Bedrock project, for the approved models only' });
    else if (/^Grant\d+/.test(sid)) {
      const text = GRANT_TEXT.find(([test]) => actions.some((a) => test.test(a)))?.[1];
      // A bucket grant names the bucket and its objects: show the bucket once.
      allows.push({ text: text ?? `Allow ${actions.join(', ')}`, items: unique(resources.map((r) => resourceName(r).replace(/\/\*$/, ''))) });
    } else allows.push({ text: `Allow ${actions.join(', ')}`, items: resources.filter((r) => r !== '*') });
  }
  return { allows, denies, modelAccessSuspended, callsModels };
}

/** Who may use the role, from its trust policy. */
export function trustText(trust: PolicyLike | undefined): string {
  const st = (trust?.Statement?.[0] ?? {}) as Statement & { Principal?: { Service?: string | string[]; AWS?: string | string[] } };
  const services = list(st.Principal?.Service);
  const account = list(st.Condition?.StringEquals?.['aws:SourceAccount'])[0];
  if (services.length === 1 && services[0] === 'lambda.amazonaws.com') return `Only AWS Lambda functions${account ? ` in account ${account}` : ''} can use this role.`;
  if (services.length) return `Only these AWS services can use this role: ${services.join(', ')}.`;
  return 'See the trust policy for who can use this role.';
}

/** What ACP will put in a managed role for a card that has not been saved yet. A preview, not the compiled role. */
export function rolePreview(card: Pick<AgentCardData, 'id' | 'modelRefs'>): RoleLine[] {
  const id = card.id || 'agent-id';
  return [
    { text: 'Call Agent Control Plane’s agent API: ask for permits, send tool requests and report its runs' },
    { text: 'Write its own logs', items: [`/aws/lambda/${id}-sbx*`, `/aws/lambda/${id}-prod*`] },
    card.modelRefs.length
      ? { text: 'Call these models, once each is approved in the catalogue and allowed by policy', items: [...card.modelRefs] }
      : { text: 'Call no model: none is chosen yet, so the role allows none' },
  ];
}
