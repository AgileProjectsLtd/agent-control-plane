// SPDX-License-Identifier: Apache-2.0
// The four executive views. Fixed in code: each role gets one page built from the metric dictionary.
import type { DashboardRole, DatePreset, GroupBy, WidgetType } from './vocabulary';

export interface DashboardWidget {
  type: WidgetType;
  title: string;
  metrics: string[];
  groupBy?: GroupBy;
  limit?: number;
}
export interface DashboardDefinition {
  id: DashboardRole;
  title: string;
  question: string;
  period: DatePreset;
  widgets: DashboardWidget[];
}

const kpi = (metric: string, title: string): DashboardWidget => ({ type: 'kpi', title, metrics: [metric] });

export const DASHBOARDS: Record<DashboardRole, DashboardDefinition> = {
  ceo: {
    id: 'ceo',
    title: 'AI across the organisation',
    question: 'What AI do we use, who owns it, and is it paying its way?',
    period: 'last_6_months',
    widgets: [
      kpi('registered_use_cases', 'Use cases'),
      kpi('live_use_cases', 'Live'),
      kpi('active_users', 'People using AI'),
      kpi('ai_cost', 'AI cost'),
      kpi('validated_benefit', 'Validated benefit'),
      { type: 'bar', title: 'Use cases by business unit', metrics: ['registered_use_cases'], groupBy: 'business_unit' },
      { type: 'line', title: 'Cost and validated benefit by month', metrics: ['ai_cost', 'validated_benefit'], groupBy: 'month' },
      { type: 'table', title: 'Cost and value by use case', metrics: ['ai_cost', 'uses', 'claimed_benefit', 'validated_benefit'], groupBy: 'use_case', limit: 10 },
    ],
  },
  cfo: {
    id: 'cfo',
    title: 'Cost and value',
    question: 'What does AI cost, is it within budget, and which benefits has Finance confirmed?',
    period: 'last_6_months',
    widgets: [
      kpi('ai_cost', 'AI cost'),
      kpi('budget_utilisation', 'Budget used this month'),
      kpi('use_cases_over_budget', 'Over budget this month'),
      kpi('validated_benefit', 'Validated benefit'),
      kpi('net_benefit', 'Net benefit'),
      { type: 'line', title: 'AI cost by month', metrics: ['ai_cost'], groupBy: 'month' },
      { type: 'bar', title: 'AI cost by provider', metrics: ['ai_cost'], groupBy: 'provider' },
      { type: 'table', title: 'Budget used this month by use case', metrics: ['budget_utilisation'], groupBy: 'use_case', limit: 20 },
      { type: 'table', title: 'Benefits by use case', metrics: ['claimed_benefit', 'validated_benefit', 'realised_benefit', 'return_on_cost'], groupBy: 'use_case', limit: 20 },
    ],
  },
  cto: {
    id: 'cto',
    title: 'The register',
    question: 'What is in the register, where does it come from, and what needs attention?',
    period: 'last_6_months',
    widgets: [
      kpi('registered_use_cases', 'Use cases'),
      kpi('pipeline_use_cases', 'In the pipeline'),
      kpi('paused_use_cases', 'Paused'),
      kpi('review_due_use_cases', 'Due for review'),
      kpi('connected_coverage', 'Connected coverage'),
      { type: 'bar', title: 'Use cases by provider', metrics: ['registered_use_cases'], groupBy: 'provider' },
      { type: 'bar', title: 'Use cases by kind', metrics: ['registered_use_cases'], groupBy: 'type' },
      { type: 'line', title: 'Uses by month', metrics: ['uses'], groupBy: 'month' },
      { type: 'table', title: 'Usage and cost by use case', metrics: ['uses', 'active_users', 'ai_cost', 'cost_per_use'], groupBy: 'use_case', limit: 20 },
    ],
  },
  compliance: {
    id: 'compliance',
    title: 'Oversight',
    question: 'Is every use case owned, assessed and approved, and what breaks our rules?',
    period: 'last_6_months',
    widgets: [
      kpi('live_without_approval', 'Live without approval'),
      kpi('awaiting_approval', 'Awaiting approval'),
      kpi('flagged_use_cases', 'Flagged by a rule'),
      kpi('use_cases_missing_owner', 'Without a named owner'),
      kpi('review_due_use_cases', 'Due for review'),
      { type: 'bar', title: 'Use cases by risk', metrics: ['registered_use_cases'], groupBy: 'risk' },
      { type: 'table', title: 'Oversight by business unit', metrics: ['registered_use_cases', 'high_risk_use_cases', 'sensitive_data_use_cases', 'live_without_approval', 'flagged_use_cases'], groupBy: 'business_unit' },
    ],
  },
};
