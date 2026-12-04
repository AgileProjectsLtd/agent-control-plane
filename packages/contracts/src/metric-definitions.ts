// SPDX-License-Identifier: Apache-2.0
// Central metric dictionary. Dashboards may reference only these IDs.
import type { GroupBy } from './vocabulary';

export interface MetricDefinition {
  id: string;
  label: string;
  unit: 'count' | 'percent' | 'money' | 'hours';
  definition: string;
  /** `sum`: adds up over months. `ratio`: recomputed from summed parts. `snapshot`: the register as it stands now. */
  aggregation: 'sum' | 'ratio' | 'snapshot';
  groupable: GroupBy[];
}

const register: GroupBy[] = ['business_unit', 'provider', 'type', 'risk'];
const activity: GroupBy[] = ['month', 'use_case', 'business_unit', 'provider', 'type', 'risk'];
const value: GroupBy[] = ['month', 'use_case', 'business_unit'];

export const METRIC_DEFINITIONS: MetricDefinition[] = [
  { id: 'registered_use_cases', label: 'Use cases', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Entries in the register that are not retired. Its note gives the number retired and the number the register holds in all.' },
  { id: 'live_use_cases', label: 'Live', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Use cases recorded as in use.' },
  { id: 'pipeline_use_cases', label: 'In the pipeline', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Ideas, assessed and approved use cases that are not live yet.' },
  { id: 'paused_use_cases', label: 'Paused', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Use cases recorded as paused.' },
  { id: 'use_cases_missing_owner', label: 'Without a named owner', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Entries that do not name an owner with an email address.' },
  { id: 'live_without_approval', label: 'Live without approval', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Use cases in use that have no approval recorded here.' },
  { id: 'awaiting_approval', label: 'Awaiting approval', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Use cases with an approval request that has not been decided.' },
  { id: 'high_risk_use_cases', label: 'High or critical risk', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Entries rated high or critical risk.' },
  { id: 'sensitive_data_use_cases', label: 'Handling information about people', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Entries that say they handle personal, health or children’s information.' },
  { id: 'flagged_use_cases', label: 'Flagged by a rule', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Entries that break a switched-on rule and have no approved exception.' },
  { id: 'review_due_use_cases', label: 'Due for review', unit: 'count', aggregation: 'snapshot', groupable: register, definition: 'Entries nobody has confirmed or changed within the review period.' },
  { id: 'connected_coverage', label: 'Connected coverage', unit: 'percent', aggregation: 'snapshot', groupable: ['business_unit'], definition: 'Use cases whose activity is read from, or controlled at, the provider / registered use cases. Entries that are only declared count as not covered.' },
  { id: 'uses', label: 'Uses', unit: 'count', aggregation: 'sum', groupable: activity, definition: 'Times a use case was used, from recorded monthly figures.' },
  { id: 'active_users', label: 'People using AI', unit: 'count', aggregation: 'sum', groupable: activity, definition: 'People reported as using each use case in its most recent recorded month, added up. One person using two use cases counts twice.' },
  { id: 'ai_cost', label: 'AI cost', unit: 'money', aggregation: 'sum', groupable: activity, definition: 'Recorded cost of AI. As entered or imported; not reconciled to a provider bill.' },
  { id: 'cost_per_use', label: 'Cost per use', unit: 'money', aggregation: 'ratio', groupable: activity, definition: 'Recorded cost / recorded uses.' },
  { id: 'budget_utilisation', label: 'Budget used this month', unit: 'percent', aggregation: 'snapshot', groupable: ['use_case'], definition: 'Recorded cost for the current month / monthly limit.' },
  { id: 'use_cases_over_budget', label: 'Over budget this month', unit: 'count', aggregation: 'snapshot', groupable: [], definition: 'Use cases whose recorded cost for the current month is above their monthly limit.' },
  { id: 'claimed_benefit', label: 'Claimed benefit', unit: 'money', aggregation: 'sum', groupable: value, definition: 'Monetary benefit entered by owners, not yet validated.' },
  { id: 'validated_benefit', label: 'Validated benefit', unit: 'money', aggregation: 'sum', groupable: value, definition: 'Monetary benefits approved by Finance.' },
  { id: 'realised_benefit', label: 'Realised benefit', unit: 'money', aggregation: 'sum', groupable: value, definition: 'Validated monetary benefits that Finance has confirmed as realised.' },
  { id: 'capacity_released_hours', label: 'Capacity released (hours)', unit: 'hours', aggregation: 'sum', groupable: value, definition: 'Validated capacity released; non-cash unless Finance converts it.' },
  { id: 'net_benefit', label: 'Net benefit', unit: 'money', aggregation: 'ratio', groupable: value, definition: 'Validated monetary benefit minus recorded AI cost.' },
  { id: 'return_on_cost', label: 'Return on AI cost', unit: 'percent', aggregation: 'ratio', groupable: value, definition: '(Validated benefit − AI cost) / AI cost × 100; N/A without validated benefit or recorded cost.' },
];

export const METRIC_IDS = METRIC_DEFINITIONS.map((m) => m.id);
export const metricDefinition = (id: string): MetricDefinition | undefined => METRIC_DEFINITIONS.find((m) => m.id === id);
