// SPDX-License-Identifier: Apache-2.0
// Cards / list view switch shared by the registry pages, remembered per page in this browser.
import { useState } from 'react';
import { Button, Segmented, compareSortValues, type SortDir, type SortValue } from '@acp/ui';

export type View = 'cards' | 'list';

export function useView(key: string): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => {
    try {
      return window.localStorage.getItem(key) === 'list' ? 'list' : 'cards';
    } catch {
      return 'cards';
    }
  });
  return [
    view,
    (v) => {
      setView(v);
      try {
        window.localStorage.setItem(key, v);
      } catch {
        // The choice simply is not remembered.
      }
    },
  ];
}

export function ViewSwitch({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  return (
    <Segmented
      label="View"
      value={view}
      onChange={onChange}
      options={[
        { id: 'cards', label: 'Cards', icon: 'grid' },
        { id: 'list', label: 'List', icon: 'rows' },
      ]}
    />
  );
}

export interface SortOption<T> {
  id: string;
  label: string;
  value: (row: T) => SortValue;
  /** Numeric options start with the largest first. */
  numeric?: boolean;
}

export interface SortState {
  key: string;
  dir: SortDir;
}

export function sortRows<T>(rows: T[], options: Array<SortOption<T>>, sort: SortState): T[] {
  const value = options.find((o) => o.id === sort.key)?.value;
  if (!value) return rows;
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => compareSortValues(value(a.r), value(b.r), sort.dir) || a.i - b.i)
    .map((x) => x.r);
}

/** "Sort by" select plus a direction toggle, for card grids. */
export function SortControl<T>({ label, options, sort, onChange, testId }: { label: string; options: Array<SortOption<T>>; sort: SortState; onChange: (s: SortState) => void; testId?: string }) {
  return (
    <>
      <label className="inline-field">
        Sort by
        <select className="acp-select" aria-label={label} value={sort.key} onChange={(e) => onChange({ key: e.target.value, dir: options.find((o) => o.id === e.target.value)?.numeric ? 'desc' : 'asc' })} data-testid={testId}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <Button
        className="acp-btn--icon"
        onClick={() => onChange({ key: sort.key, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}
        aria-label={sort.dir === 'asc' ? 'Sorted ascending. Switch to descending' : 'Sorted descending. Switch to ascending'}
        title={sort.dir === 'asc' ? 'Ascending' : 'Descending'}
        data-testid={testId ? `${testId}-dir` : undefined}
      >
        <span aria-hidden="true">{sort.dir === 'asc' ? '↑' : '↓'}</span>
      </Button>
    </>
  );
}
