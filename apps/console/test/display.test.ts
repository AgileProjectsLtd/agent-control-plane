// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { compareSortValues, initials } from '@acp/ui';
import { personName } from '../src/components/AgentCard';
import { sortRows } from '../src/components/view';
import { headline, title, usd } from '../src/format';

describe('console display helpers', () => {
  it('formats money without making zero or small costs misleading', () => {
    expect(usd(0)).toBe('$0.00');
    expect(usd(19_800)).toBe('$0.0198');
    expect(usd(12_660_000)).toBe('$12.66');
    expect(usd(null)).toBe('N/A');
    expect(headline({ value: 10_560_000_000, unit: 'micro_usd' } as never)).toBe('$10,560');
    expect(headline({ value: 60_410_000, unit: 'micro_usd' } as never)).toBe('$60.41');
    expect(headline({ value: null, unit: 'micro_usd' } as never)).toBe('N/A');
  });

  it('turns identifiers into display text and leaves opaque ids alone', () => {
    expect(title('customer-service')).toBe('Customer service');
    expect(personName('lena.brandt')).toBe('Lena Brandt');
    expect(personName('mei.tanaka-ruiz@example.org')).toBe('Mei Tanaka-Ruiz');
    expect(personName('usr_01HZX')).toBe('usr_01HZX');
    expect(initials('Lena Brandt')).toBe('LB');
    expect(initials('admin@example.org')).toBe('A');
  });

  it('sorts unknown values last in both directions and keeps ties stable', () => {
    expect(compareSortValues(null, 3, 'asc')).toBeGreaterThan(0);
    expect(compareSortValues(null, 3, 'desc')).toBeGreaterThan(0);
    expect(compareSortValues('agent-10', 'agent-9', 'asc')).toBeGreaterThan(0);
    const rows = [
      { id: 'a', spend: 5 },
      { id: 'b', spend: null },
      { id: 'c', spend: 9 },
      { id: 'd', spend: 5 },
    ];
    const options = [{ id: 'spend', label: 'Spend', value: (r: (typeof rows)[number]) => r.spend }];
    expect(sortRows(rows, options, { key: 'spend', dir: 'desc' }).map((r) => r.id)).toEqual(['c', 'a', 'd', 'b']);
    expect(sortRows(rows, options, { key: 'spend', dir: 'asc' }).map((r) => r.id)).toEqual(['a', 'd', 'c', 'b']);
    expect(sortRows(rows, options, { key: 'unknown', dir: 'asc' })).toBe(rows);
  });
});
