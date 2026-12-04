// SPDX-License-Identifier: Apache-2.0
// Central metric dictionary. Dashboards may reference only these IDs.

export interface MetricDefinition {
  id: string;
  label: string;
  unit: 'count' | 'percent' | 'micro_usd' | 'tokens' | 'ratio' | 'hours';
  definition: string;
  numerator?: string;
  denominator?: string;
  /** Aggregation semantics across agents: sums are additive; ratios are recomputed from summed parts. */
  aggregation: 'sum' | 'ratio' | 'snapshot';
  groupable: Array<'day' | 'month' | 'agent' | 'business_unit' | 'model' | 'stage'>;
}

const dims = ['day', 'month', 'agent', 'business_unit', 'stage'] as const;

export const METRIC_DEFINITIONS: MetricDefinition[] = [
  { id: 'registered_agents', label: 'Registered agents', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit', 'stage'], definition: 'Count of non-retired registry entries.' },
  { id: 'draft_agents', label: 'Draft agents', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Registered agents not yet marked as in use.' },
  { id: 'active_production_agents', label: 'Active agents', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Agents marked as in use that are not suspended or retired.' },
  { id: 'suspended_agents', label: 'Suspended agents', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Agents currently suspended.' },
  { id: 'agents_missing_owners', label: 'Agents missing owners', unit: 'count', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Non-retired agents lacking a business or technical owner.' },
  { id: 'run_count', label: 'Runs', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Runs started, from recorded daily summaries.' },
  { id: 'technical_success_rate', label: 'Technical success rate', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'runs_succeeded', denominator: 'runs_terminal_eligible', definition: 'Succeeded runs / (succeeded + failed) runs; cancelled runs shown separately.' },
  { id: 'runs_failed', label: 'Failed runs', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Runs recorded as failed.' },
  { id: 'runs_cancelled', label: 'Cancelled runs', unit: 'count', aggregation: 'sum', groupable: [...dims], definition: 'Runs recorded as cancelled.' },
  { id: 'functional_success_rate', label: 'Functional success rate', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'functional_passed', denominator: 'functional_evaluated', definition: 'Passed functional evaluations / evaluated eligible outputs.' },
  { id: 'business_success_rate', label: 'Business success rate', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'business_success', denominator: 'business_verified', definition: 'Successful verified business outcomes / verified outcomes. Coverage of eligible runs disclosed separately.' },
  { id: 'business_outcome_coverage', label: 'Business outcome coverage', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'business_verified', denominator: 'run_count', definition: 'Runs with a reported business outcome / runs.' },
  { id: 'human_intervention_rate', label: 'Human intervention rate', unit: 'percent', aggregation: 'ratio', groupable: [...dims], numerator: 'runs_with_intervention', denominator: 'run_count', definition: 'Runs that needed a person to step in / runs.' },
  { id: 'model_calls', label: 'Model calls', unit: 'count', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'Model calls, from recorded daily summaries.' },
  { id: 'input_tokens', label: 'Input tokens', unit: 'tokens', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'Input tokens, from recorded daily summaries.' },
  { id: 'output_tokens', label: 'Output tokens', unit: 'tokens', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'Output tokens, from recorded daily summaries.' },
  { id: 'total_tokens', label: 'Total tokens', unit: 'tokens', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'All recorded token classes.' },
  { id: 'model_cost_usd', label: 'AI running cost', unit: 'micro_usd', aggregation: 'sum', groupable: [...dims, 'model'], definition: 'Recorded cost of AI usage. As entered or imported; not reconciled to a provider bill.' },
  { id: 'cost_per_run', label: 'Cost per run', unit: 'micro_usd', aggregation: 'ratio', groupable: [...dims], numerator: 'model_cost_usd', denominator: 'run_count', definition: 'Attributed operating cost / eligible run count.' },
  { id: 'cost_per_success', label: 'Cost per success', unit: 'micro_usd', aggregation: 'ratio', groupable: [...dims], numerator: 'model_cost_usd', denominator: 'business_success', definition: 'Attributed operating cost / successful verified business outcomes.' },
  { id: 'budget_utilisation', label: 'Budget utilisation', unit: 'percent', aggregation: 'snapshot', groupable: ['agent', 'stage'], definition: 'Recorded spend / active limit for the current UTC month.' },
  { id: 'compliance_coverage', label: 'Connected coverage', unit: 'percent', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Registered agents whose activity is read from, or controlled at, the provider / registered agents. Entries that are only declared count as not covered.' },
  { id: 'claimed_benefit_usd', label: 'Claimed benefit', unit: 'micro_usd', aggregation: 'sum', groupable: ['month', 'agent', 'business_unit'], definition: 'Monetary benefit entered by agent owners, not yet validated.' },
  { id: 'verified_gross_benefit_usd', label: 'Validated benefit', unit: 'micro_usd', aggregation: 'sum', groupable: ['month', 'agent', 'business_unit'], definition: 'Finance-approved monetary benefits, excluding double counting.' },
  { id: 'realised_benefit_usd', label: 'Realised benefit', unit: 'micro_usd', aggregation: 'sum', groupable: ['month', 'agent', 'business_unit'], definition: 'Validated monetary benefits that Finance has confirmed as realised.' },
  { id: 'capacity_released_hours', label: 'Capacity released (hours)', unit: 'hours', aggregation: 'sum', groupable: ['month', 'agent', 'business_unit'], definition: 'Validated capacity released; non-cash unless Finance converts it.' },
  { id: 'net_operating_benefit_usd', label: 'Net operating benefit', unit: 'micro_usd', aggregation: 'ratio', groupable: ['month', 'agent', 'business_unit'], definition: 'Verified gross monetary benefit minus attributed recurring operating cost.' },
  { id: 'operating_roi', label: 'Operating ROI', unit: 'percent', aggregation: 'ratio', groupable: ['month', 'agent', 'business_unit'], definition: '(Verified gross benefit − operating cost) / operating cost × 100; N/A if zero or unknown denominator.' },
];

export const METRIC_IDS = METRIC_DEFINITIONS.map((m) => m.id);
export const metricDefinition = (id: string): MetricDefinition | undefined => METRIC_DEFINITIONS.find((m) => m.id === id);
