// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { compareSortValues, initials } from '@acp/ui';
import { amountText, headline, metric, money, monthLabel, recentMonths, sentence, title, toCount, toMicros } from '../src/format';
import { actionLabel, roleList, ruleLabel } from '../src/words';

describe('money', () => {
  it('is written in the workspace currency, without making zero or small costs misleading', () => {
    expect(money(0, 'USD')).toBe('$0.00');
    expect(money(19_800, 'USD')).toBe('$0.0198');
    expect(money(12_660_000, 'AUD')).toBe('A$12.66');
    expect(money(1_250_000_000, 'INR')).toBe('₹1,250.00');
    expect(money(-4_000_000, 'MYR')).toBe('-RM4.00');
    expect(money(1_250_000_000, 'JPY')).toBe('JP¥1,250');
    expect(money(89_000_000_000, 'KRW')).toBe('₩89,000');
    expect(money(5_000_000, 'SGD')).toBe('S$5.00');
    expect(money(null, 'USD')).toBe('N/A');
    expect(money(undefined, 'CNY')).toBe('N/A');
  });

  it('drops the cents from large headline figures only', () => {
    expect(headline({ metric: 'ai_cost', value: 10_560_000_000, unit: 'money', complete: true }, 'AUD')).toBe('A$10,560');
    expect(headline({ metric: 'ai_cost', value: 60_410_000, unit: 'money', complete: true }, 'AUD')).toBe('A$60.41');
    expect(headline({ metric: 'ai_cost', value: null, unit: 'money', complete: false }, 'AUD')).toBe('N/A');
  });

  it('shows every other unit plainly, and unknown as N/A rather than zero', () => {
    expect(metric({ metric: 'live_use_cases', value: 12, unit: 'count', complete: true })).toBe('12');
    expect(metric({ metric: 'budget_utilisation', value: 82.456, unit: 'percent', complete: true })).toBe('82.46%');
    expect(metric({ metric: 'capacity_released_hours', value: 40, unit: 'hours', complete: true })).toBe('40 h');
    expect(metric({ metric: 'return_on_cost', value: null, unit: 'percent', complete: false })).toBe('N/A');
    expect(metric(undefined)).toBe('N/A');
  });

  it('reads what a person types into an amount box', () => {
    expect(toMicros('1050.50')).toBe(1_050_500_000);
    expect(toMicros('1,050.50')).toBe(1_050_500_000);
    expect(toMicros('A$ 12')).toBe(12_000_000);
    expect(toMicros('0')).toBe(0);
    expect(toMicros('')).toBeNull();
    expect(toMicros('-5')).toBeNull();
    expect(toMicros('twelve')).toBeNull();
    expect(toMicros('1.2.3')).toBeNull();
  });

  it('puts a recorded amount back into a box as it was typed', () => {
    expect(amountText(1_050_500_000)).toBe('1050.5');
    expect(amountText(5_000_000_000)).toBe('5000');
    expect(amountText(19_800)).toBe('0.0198');
    expect(amountText(0)).toBe('');
    expect(amountText(null)).toBe('');
    expect(toMicros(amountText(1_234_560_000))).toBe(1_234_560_000);
  });

  it('reads whole numbers only for counts', () => {
    expect(toCount('1,200')).toBe(1200);
    expect(toCount('0')).toBe(0);
    expect(toCount('12.5')).toBeNull();
    expect(toCount('-3')).toBeNull();
    expect(toCount('')).toBeNull();
  });
});

describe('dates and words', () => {
  it('names months and lists the most recent ones, newest first', () => {
    expect(monthLabel('2026-11')).toBe('November 2026');
    expect(monthLabel('not-a-month')).toBe('not-a-month');
    expect(recentMonths(3, new Date('2026-01-15T12:00:00Z'))).toEqual(['2026-01', '2025-12', '2025-11']);
    // The last hours of a month in one timezone are already the next month in UTC, which is what ACP uses.
    expect(recentMonths(1, new Date('2026-03-31T23:30:00Z'))).toEqual(['2026-03']);
  });

  it('turns references into display text', () => {
    expect(title('customer-service')).toBe('Customer service');
    expect(sentence('only an idea can be assessed; this use case is live')).toBe('Only an idea can be assessed; this use case is live.');
    expect(sentence('Already a sentence.')).toBe('Already a sentence.');
    expect(initials('Lena Brandt')).toBe('LB');
    expect(initials('admin@example.org')).toBe('A');
  });

  it('uses the register’s own words for roles, rules and audit entries', () => {
    expect(roleList(['cto', 'compliance'])).toBe('IT lead, Compliance lead');
    expect(roleList([])).toBe('No role');
    expect(ruleLabel('independent_approval')).toBe('Nobody approves their own request');
    expect(actionLabel('useCase.pause')).toBe('Use case paused');
    expect(actionLabel('settings.rules.change')).toBe('Rules changed');
    // An entry this console has no words for is still shown readably, never hidden or shown as a code.
    expect(actionLabel('workspace.suspend')).toBe('Access suspended');
    expect(actionLabel('administrator.invite')).toBe('Administrator invited from the AWS account');
    expect(actionLabel('someThing.newHere')).toBe('Some thing new here');
  });

  it('sorts unknown values last in both directions', () => {
    expect(compareSortValues(null, 3, 'asc')).toBeGreaterThan(0);
    expect(compareSortValues(null, 3, 'desc')).toBeGreaterThan(0);
    expect(compareSortValues('use-case-10', 'use-case-9', 'asc')).toBeGreaterThan(0);
  });
});
