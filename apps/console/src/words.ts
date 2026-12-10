// SPDX-License-Identifier: Apache-2.0
// The words the console uses for ACP's fixed lists. Plain language for people who do not work in IT.
import {
  ROLE_DEFINITIONS,
  ruleDefinition,
  type AgentSwitchState,
  type ApprovalState,
  type ApprovalStatus,
  type BenefitState,
  type BenefitType,
  type BuiltinRole,
  type CoverageLevel,
  type DataCategory,
  type DatePreset,
  type RiskLevel,
  type SetupStep,
  type UseCaseState,
} from '@acp/contracts';
import type { Tone } from '@acp/ui';
import { title } from './format';

export const STATE_LABEL: Record<UseCaseState, string> = { idea: 'Idea', assessed: 'Assessed', approved: 'Approved', live: 'Live', paused: 'Paused', retired: 'Retired' };
export const STATE_TONE: Record<UseCaseState, Tone> = { idea: 'neutral', assessed: 'info', approved: 'info', live: 'ok', paused: 'danger', retired: 'neutral' };
export const STATE_MEANING: Record<UseCaseState, string> = {
  idea: 'Proposed, not yet looked at.',
  assessed: 'Someone has checked what it is for, what information it handles and how risky it is.',
  approved: 'Signed off. It can be marked live when people start using it.',
  live: 'In use.',
  paused: 'Paused for now.',
  retired: 'No longer used. Its record and history are kept.',
};

export const RISK_LABEL: Record<RiskLevel, string> = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
export const RISK_TONE: Record<RiskLevel, Tone> = { low: 'ok', medium: 'info', high: 'warn', critical: 'danger' };
export const RISK_HELP: Record<RiskLevel, string> = {
  low: 'A mistake would be a nuisance, easily noticed and fixed.',
  medium: 'A mistake could waste time or money, or embarrass us.',
  high: 'A mistake could harm a person, break a law or cost a lot.',
  critical: 'A mistake could cause serious harm to people or to the organisation.',
};

export const DATA_LABEL: Record<DataCategory, string> = {
  public: 'Public information',
  internal: 'Internal information',
  confidential: 'Confidential business information',
  financial: 'Financial information',
  personal: 'Personal information',
  health: 'Health information',
  children: 'Information about children',
};
export const DATA_HELP: Record<DataCategory, string> = {
  public: 'Already published, such as our website.',
  internal: 'Everyday working documents and emails.',
  confidential: 'Contracts, plans, board papers.',
  financial: 'Budgets, invoices, payroll totals.',
  personal: 'Names, contact details, staff or customer records.',
  health: 'Health information about a person.',
  children: 'Anything about people under 18.',
};

export const BENEFIT_LABEL: Record<BenefitType, string> = {
  realised_cost_saving: 'Money saved',
  capacity_released: 'Staff time freed up',
  revenue_uplift: 'Extra income',
  avoided_cost: 'Cost avoided',
  working_capital: 'Cash freed up',
  quality: 'Better quality',
  risk: 'Lower risk',
};
export const BENEFIT_STATE_LABEL: Record<BenefitState, string> = {
  claimed: 'Waiting for Finance',
  validated: 'Validated',
  realised: 'Realised',
  rejected: 'Rejected',
  correction_requested: 'Sent back for correction',
  superseded: 'Replaced by a newer entry',
};
export const BENEFIT_STATE_TONE: Record<BenefitState, Tone> = { claimed: 'warn', validated: 'ok', realised: 'ok', rejected: 'danger', correction_requested: 'warn', superseded: 'neutral' };

export const APPROVAL_LABEL: Record<ApprovalStatus, string> = { none: 'Not yet approved', pending: 'Awaiting approval', approved: 'Approved', rejected: 'Approval rejected', lapsed: 'Needs approving again' };
export const APPROVAL_TONE: Record<ApprovalStatus, Tone> = { none: 'neutral', pending: 'warn', approved: 'ok', rejected: 'danger', lapsed: 'warn' };
export const REQUEST_STATE_LABEL: Record<ApprovalState, string> = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn' };
export const REQUEST_STATE_TONE: Record<ApprovalState, Tone> = { pending: 'warn', approved: 'ok', rejected: 'danger', withdrawn: 'neutral' };

export const roleLabel = (role: BuiltinRole | string): string => ROLE_DEFINITIONS[role as BuiltinRole]?.label ?? title(role);
export const roleList = (roles: readonly string[]): string => (roles.length ? roles.map(roleLabel).join(', ') : 'No role');
export const ruleLabel = (ruleId: string | undefined): string => (ruleId ? (ruleDefinition(ruleId)?.label ?? title(ruleId)) : '');

export const PERIOD_LABEL: Record<DatePreset, string> = {
  this_month: 'This month',
  last_month: 'Last month',
  last_3_months: 'Last 3 months',
  last_6_months: 'Last 6 months',
  last_12_months: 'Last 12 months',
  year_to_date: 'This year so far',
};

export const VIEW_LABEL: Record<string, string> = { ceo: 'Chief Executive', cfo: 'Finance', cto: 'IT', compliance: 'Compliance' };

export const SETUP_LABEL: Record<SetupStep, { title: string; help: string; to: string; action: string }> = {
  organisation: { title: 'Check your organisation’s details', help: 'Its name, the currency you keep costs in and your business units.', to: '/settings', action: 'Open Settings' },
  'first-use-case': { title: 'Add your first use case', help: 'Start with an AI tool people already use, such as a licensed assistant.', to: '/use-cases/new', action: 'Add a use case' },
  rules: { title: 'Choose your rules', help: 'Decide which rules apply, such as who has to sign off what.', to: '/rules', action: 'Open Rules' },
  budget: { title: 'Set a monthly budget', help: 'A limit to compare recorded cost against. You can leave it without a limit.', to: '/cost-and-value', action: 'Open Cost and value' },
  invite: { title: 'Invite your colleagues', help: 'Hand the Finance, IT and Compliance roles to the people who do those jobs.', to: '/people', action: 'Open People' },
};

const ACTION_LABEL: Record<string, string> = {
  'useCase.register': 'Use case added',
  'useCase.card.update': 'Use case details changed',
  'useCase.assess': 'Use case assessed',
  'useCase.goLive': 'Use case marked live',
  'useCase.pause': 'Use case paused',
  'useCase.resume': 'Use case resumed',
  'useCase.retire': 'Use case retired',
  'useCase.review': 'Use case confirmed as accurate',
  'approval.request': 'Approval asked for',
  'approval.decide': 'Approval signed off or rejected',
  'approval.withdraw': 'Approval request withdrawn',
  'activity.record': 'Usage and cost recorded',
  'activity.correct': 'Usage and cost corrected',
  'benefit.create': 'Benefit entered',
  'benefit.validate': 'Benefit reviewed by Finance',
  'benefit.realise': 'Benefit marked realised',
  'settings.organisation.change': 'Organisation details changed',
  'settings.rules.change': 'Rules changed',
  'settings.budgets.change': 'Budgets changed',
  'setup.step': 'Setup step completed',
  'workspace.create': 'Workspace set up',
  'workspace.delete': 'Workspace deleted',
  'workspace.export': 'Everything exported',
  'workspace.suspend': 'Access suspended',
  'workspace.restore': 'Access restored',
  'administrator.invite': 'Administrator invited from the AWS account',
  'administrator.grant': 'Made an administrator from the AWS account',
  'member.add': 'Person joined',
  'member.roles': 'Roles changed',
  'member.remove': 'Person removed',
  'invitation.create': 'Person invited',
  'invitation.accept': 'Invitation accepted',
  'invitation.decline': 'Invitation declined',
  'invitation.revoke': 'Invitation withdrawn',
  'awsAgents.check': 'AWS account looked at for agents',
  'awsAgent.link': 'Use case linked to an AWS agent',
  'awsAgent.unlink': 'Link to an AWS agent removed',
  'awsAgent.switchOff': 'AWS agent switched off',
  'awsAgent.switchOn': 'AWS agent switched back on',
  'awsAgent.drift': 'AWS agent found not to match what is recorded here',
};
/** What an audit entry records, in plain words. Entries this console does not know are shown readably, never hidden. */
export const actionLabel = (action: string): string => ACTION_LABEL[action] ?? title(action.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\./g, ' ').toLowerCase());
export const KNOWN_ACTIONS: ReadonlyArray<{ value: string; label: string }> = Object.entries(ACTION_LABEL).map(([value, label]) => ({ value, label }));

/** How much of an entry is checked against the tool itself. Only a link to an agent found at AWS raises it. */
export const COVERAGE_LABEL: Record<CoverageLevel, string> = { declared: 'Declared', connected: 'Connected', enforced: 'Enforced' };
export const COVERAGE_TONE: Record<CoverageLevel, Tone> = { declared: 'neutral', connected: 'info', enforced: 'ok' };
export const COVERAGE_HELP: Record<CoverageLevel, string> = {
  declared: 'Recorded here by its owner. Agent Control Plane is not connected to the tool, so nothing has been checked against it.',
  connected: 'Linked to an agent found in the AWS account. Whether it takes requests and how often it is used are read from AWS. Agent Control Plane cannot switch it off.',
  enforced: 'Linked to an agent found in the AWS account. Its usage is read from AWS, and pausing or retiring this entry switches the agent off there.',
};
/** A link to the demo's simulated AWS account never reads as a real connection. */
type Covered = { coverage: CoverageLevel; awsAgent?: { simulated: boolean } };
export const coverageLabel = (u: Covered): string => `${COVERAGE_LABEL[u.coverage]}${u.awsAgent?.simulated ? ' (simulated)' : ''}`;
export const coverageHelp = (u: Covered): string => (u.awsAgent?.simulated ? `${COVERAGE_HELP[u.coverage].replace(/the AWS account/, 'a simulated AWS account')} Nothing real is read or switched.` : COVERAGE_HELP[u.coverage]);
export const DECLARED_HELP = `Declared: ${COVERAGE_HELP.declared.replace(/^R/, 'r')}`;

/** What AWS reported the last time it was asked. */
export const SWITCH_LABEL: Record<AgentSwitchState, string> = { on: 'Taking requests', off: 'Refusing requests', partly_off: 'Partly switched off', unknown: 'Not known' };
export const SWITCH_TONE: Record<AgentSwitchState, Tone> = { on: 'ok', off: 'danger', partly_off: 'warn', unknown: 'neutral' };

/** What "switched off" means, said wherever a person is about to rely on it. */
export const SWITCHED_OFF_MEANS = 'Switched off means AWS refuses new requests to the agent. Work already under way may finish, and code that calls a model directly, without going through the agent, is not stopped.';
