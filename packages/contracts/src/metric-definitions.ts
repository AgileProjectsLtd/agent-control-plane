// SPDX-License-Identifier: Apache-2.0
// Central metric dictionary (spec §11.2). Dashboards may reference only these IDs.

export interface MetricDefinition {
  id: string;
  label: string;
  unit: 'count' | 'percent' | 'micro_usd' | 'tokens' | 'ms' | 'ratio' | 'hours';
  definition: string;
  numerator?: string;
  denominator?: string;
  /** Aggregation semantics across agents: sums are additive; ratios are recomputed from summed parts. */
  aggregation: 'sum' | 'ratio' | 'snapshot' | 'max';
  groupable: Array<'day' | 'month' | 'agent' | 'business_unit' | 'model' | 'stage' | 'reason'>;
}

const time = ['day', 'month'] as const;
const dims = ['day', 'month', 'agent', 'business_unit', 'stage'] as const;

export const METRIC_DEFINITIONS: MetricDefinition[] = [
  { id: 'registered_agents', label: 'Registered agents', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit', 'stage'], definition: 'Count of non-retired registry entries; draft and production distinguished by state.' },
  { id: 'draft_agents', label: 'Draft / sandbox agents', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Non-retired agents without an active production release.' },
  { id: 'active_production_agents', label: 'Active production agents', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Agents with an active production release that are not suspended or retired.' },
  { id: 'suspended_agents', label: 'Suspended agents', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Agents currently suspended.' },
  { id: 'agents_missing_owners', label: 'Agents missing owners', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Non-retired agents lacking a business or technical owner.' },
  { id: 'run_count', label: 'Runs', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Unique started runs by period and stage.' },
  { id: 'technical_success_rate', label: 'Technical success rate', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'runs_succeeded', denominator: 'runs_terminal_eligible', definition: 'Successful terminal technical runs / eligible terminal technical runs; excludes in-progress; blocked and cancelled shown separately.' },
  { id: 'runs_failed', label: 'Failed runs', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Runs reported or marked failed.' },
  { id: 'runs_blocked', label: 'Blocked runs', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Runs with a denied start or ended blocked.' },
  { id: 'runs_cancelled', label: 'Cancelled runs', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Runs reported cancelled.' },
  { id: 'functional_success_rate', label: 'Functional success rate', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'functional_passed', denominator: 'functional_evaluated', definition: 'Passed functional evaluations / evaluated eligible outputs.' },
  { id: 'business_success_rate', label: 'Business success rate', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'business_success', denominator: 'business_verified', definition: 'Successful verified business outcomes / verified outcomes. Coverage of eligible runs disclosed separately.' },
  { id: 'business_outcome_coverage', label: 'Business outcome coverage', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'business_verified', denominator: 'run_count', definition: 'Runs with a reported business outcome / runs.' },
  { id: 'human_intervention_rate', label: 'Human intervention rate', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'runs_with_intervention', denominator: 'run_count', definition: 'Runs with at least one approval or escalation / runs eligible for metric.' },
  { id: 'model_calls', label: 'Model calls', unit: 'count', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'Gateway-observed model invocations.' },
  { id: 'input_tokens', label: 'Input tokens', unit: 'tokens', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'Provider-reported input tokens, deduplicated by usage event ID.' },
  { id: 'output_tokens', label: 'Output tokens', unit: 'tokens', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'Provider-reported output tokens, deduplicated by usage event ID.' },
  { id: 'total_tokens', label: 'Total tokens', unit: 'tokens', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'All provider-reported token classes.' },
  { id: 'model_cost_usd', label: 'Model inference cost', unit: 'micro_usd', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'Sum of versioned usage × corresponding price rates. Estimate unless reconciled to billing.' },
  { id: 'cost_per_run', label: 'Cost per run', unit: 'micro_usd', aggregation: 'ratio', groupable: [...dims], numerator: 'model_cost_usd', denominator: 'run_count', definition: 'Attributed operating cost / eligible run count.' },
  { id: 'cost_per_success', label: 'Cost per success', unit: 'micro_usd', aggregation: 'ratio', groupable: [...dims], numerator: 'model_cost_usd', denominator: 'business_success', definition: 'Attributed operating cost / successful verified business outcomes.' },
  { id: 'budget_utilisation', label: 'Budget utilisation', unit: 'percent', aggregation: 'snapshot', groupable: ['agent', 'stage'], definition: '(Settled spend + outstanding reservation) / active limit for the current UTC month.' },
  { id: 'budget_reserved_usd', label: 'Outstanding reservations', unit: 'micro_usd', aggregation: 'snapshot', groupable: ['agent', 'stage'], definition: 'Reserved but not yet settled spend for the current UTC month.' },
  { id: 'policy_blocks', label: 'Policy blocks', unit: 'count', aggregation: 'sum', groupable: [...dims, 'reason'], definition: 'Unique blocked action decisions (idempotent retries not double counted).' },
  { id: 'approvals_requested', label: 'Approvals requested', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Approval requests created.' },
  { id: 'approvals_pending', label: 'Pending approvals', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Approvals currently awaiting a decision.' },
  { id: 'approvals_expired', label: 'Expired approvals', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Approvals that expired without decision.' },
  { id: 'latency_p95_ms', label: 'Model latency p95', unit: 'ms', aggregation: 'max', groupable: [...time, 'agent', 'model'], definition: 'Approximate 95th percentile gateway model latency from bucketed histogram.' },
  { id: 'gateway_failures', label: 'Gateway failures', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Provider or tool execution failures and unknown outcomes.' },
  { id: 'compliance_coverage', label: 'Managed coverage', unit: 'percent', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Registered agents with evidence of managed enforcement / registered agents (not the unknown estate).' },
  { id: 'claimed_benefit_usd', label: 'Claimed benefit', unit: 'micro_usd', aggregation: 'sum', groupable: ['month', 'agent', 'business_unit'], definition: 'Monetary benefit entered by agent owners, not yet validated.' },
  { id: 'verified_gross_benefit_usd', label: 'Validated benefit', unit: 'micro_usd', aggregation: 'sum', groupable: ['month', 'agent', 'business_unit'], definition: 'Finance-approved monetary benefits, excluding double counting.' },
  { id: 'realised_benefit_usd', label: 'Realised benefit', unit: 'micro_usd', aggregation: 'sum', groupable: ['month', 'agent', 'business_unit'], definition: 'Validated monetary benefits that Finance has confirmed as realised.' },
  { id: 'capacity_released_hours', label: 'Capacity released (hours)', unit: 'hours', aggregation: 'sum', groupable: ['month', 'agent', 'business_unit'], definition: 'Validated capacity released; non-cash unless Finance converts it.' },
  { id: 'net_operating_benefit_usd', label: 'Net operating benefit', unit: 'micro_usd', aggregation: 'ratio', groupable: ['month', 'agent', 'business_unit'], definition: 'Verified gross monetary benefit minus attributed recurring operating cost.' },
  { id: 'operating_roi', label: 'Operating ROI', unit: 'percent', aggregation: 'ratio', groupable: ['month', 'agent', 'business_unit'], definition: '(Verified gross benefit − operating cost) / operating cost × 100; N/A if zero or unknown denominator.' },
];

export const METRIC_IDS = METRIC_DEFINITIONS.map((m) => m.id);
export const metricDefinition = (id: string): MetricDefinition | undefined => METRIC_DEFINITIONS.find((m) => m.id === id);
