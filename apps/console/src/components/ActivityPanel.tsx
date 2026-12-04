// SPDX-License-Identifier: Apache-2.0
// Usage and cost of one use case, month by month, as people have recorded it.
import { useState, type FormEvent } from 'react';
import type { ActivityRecord, UseCaseDetail } from '@acp/contracts';
import { Button, EmptyState, Field, Meter, Spinner, Table, useAsync } from '@acp/ui';
import { api } from '../api';
import { LoadProblem, Problem } from '../errors';
import { amountText, currencySymbol, day, money, monthLabel, recentMonths, toCount, toMicros } from '../format';
import { useSession } from '../session';

export interface MonthFigures {
  uses: string;
  activeUsers: string;
  cost: string;
  note: string;
}

export type MonthBody = { uses: number; activeUsers: number | null; costMicros: number; note?: string; source: 'manual' };

/** What a person typed for one month as the request, or what is wrong with it. Empty boxes count as nothing recorded. */
export function monthBody(f: MonthFigures): { body: MonthBody } | { problem: string } {
  const uses = f.uses.trim() ? toCount(f.uses) : 0;
  if (uses === null) return { problem: 'Times used has to be a whole number, such as 1200.' };
  const activeUsers = f.activeUsers.trim() ? toCount(f.activeUsers) : null;
  if (f.activeUsers.trim() && activeUsers === null) return { problem: 'People using it has to be a whole number, such as 40.' };
  const costMicros = f.cost.trim() ? toMicros(f.cost) : 0;
  if (costMicros === null) return { problem: 'Cost has to be an amount, such as 1050.50.' };
  return { body: { uses, activeUsers, costMicros, ...(f.note.trim() ? { note: f.note.trim() } : {}), source: 'manual' } };
}

export const figuresOf = (r: ActivityRecord | undefined): MonthFigures => ({
  uses: r && r.uses ? String(r.uses) : '',
  activeUsers: r && r.activeUsers !== null ? String(r.activeUsers) : '',
  cost: r ? amountText(r.costMicros) : '',
  note: r?.note ?? '',
});

export function budgetTone(spentMicros: number, limitMicros: number, alertPercent = 80): 'neutral' | 'warn' | 'danger' {
  if (limitMicros <= 0) return 'neutral';
  const percent = (spentMicros / limitMicros) * 100;
  return percent > 100 ? 'danger' : percent >= alertPercent ? 'warn' : 'neutral';
}

export function BudgetLine({ spentMicros, limitMicros, currency, label }: { spentMicros: number; limitMicros: number; currency: string; label: string }) {
  if (limitMicros <= 0)
    return (
      <p className="budget-line">
        <strong>{money(spentMicros, currency)}</strong> <span className="acp-muted">recorded · no limit set</span>
      </p>
    );
  const percent = Math.round((spentMicros / limitMicros) * 100);
  const text = `${label}: ${money(spentMicros, currency)} of ${money(limitMicros, currency)} (${percent}%)`;
  return (
    <div className="budget-line">
      <p>
        <strong>{money(spentMicros, currency)}</strong> <span className="acp-muted">of {money(limitMicros, currency)}</span> <span className="acp-muted">· {percent}%{percent > 100 ? ' — over the limit' : ''}</span>
      </p>
      <Meter percent={percent} label={text} tone={budgetTone(spentMicros, limitMicros)} />
    </div>
  );
}

export function ActivityPanel({ useCase, personName, onChanged }: { useCase: UseCaseDetail; personName: (userId: string | undefined) => string; onChanged: () => void }) {
  const s = useSession();
  const id = encodeURIComponent(useCase.useCaseId);
  const { data, error, loading, reload } = useAsync(() => api.data<ActivityRecord[]>(`/api/v1/use-cases/${id}/activity`), [id]);
  const months = recentMonths(12);
  const [month, setMonth] = useState(months[0]!);
  const [figures, setFigures] = useState<MonthFigures>({ uses: '', activeUsers: '', cost: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [saved, setSaved] = useState<string>();
  const canRecord = s.canFor('activity.write', useCase) && useCase.state !== 'retired';
  const rows = data ?? [];
  const pick = (m: string) => {
    setMonth(m);
    setFigures(figuresOf(rows.find((r) => r.month === m)));
    setSaved(undefined);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = monthBody(figures);
    if ('problem' in r) return setProblem(new Error(r.problem));
    setBusy(true);
    setProblem(undefined);
    try {
      await api.put(`/api/v1/use-cases/${id}/activity/${month}`, r.body);
      setSaved(`Saved for ${monthLabel(month)}.`);
      reload();
      onChanged();
    } catch (err) {
      setProblem(err);
    } finally {
      setBusy(false);
    }
  };
  const sym = currencySymbol(s.currency);
  return (
    <div className="acp-stack">
      <section className="acp-card" aria-label="This month’s budget">
        <h3>This month ({monthLabel(useCase.budget.month)})</h3>
        <BudgetLine spentMicros={useCase.budget.spentMicros} limitMicros={useCase.budget.limitMicros} currency={s.currency} label="Recorded cost against this month’s limit" />
      </section>
      {canRecord ? (
        <form className="acp-card acp-stack" onSubmit={(e) => void submit(e)} data-testid="record-month">
          <h3>Record a month</h3>
          <p className="acp-muted">Type the figures from the provider’s invoice or usage report. Recording a month again replaces what was there; the change is kept in the history.</p>
          <div className="month-form">
            <Field label="Month" htmlFor="act-month">
              <select id="act-month" className="acp-select" value={month} onChange={(e) => pick(e.target.value)}>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthLabel(m)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Times used" htmlFor="act-uses">
              <input id="act-uses" className="acp-input" inputMode="numeric" value={figures.uses} onChange={(e) => setFigures({ ...figures, uses: e.target.value })} />
            </Field>
            <Field label="People using it" htmlFor="act-users">
              <input id="act-users" className="acp-input" inputMode="numeric" value={figures.activeUsers} onChange={(e) => setFigures({ ...figures, activeUsers: e.target.value })} />
            </Field>
            <Field label={`Cost (${sym.trim()})`} htmlFor="act-cost">
              <input id="act-cost" className="acp-input" inputMode="decimal" value={figures.cost} onChange={(e) => setFigures({ ...figures, cost: e.target.value })} />
            </Field>
          </div>
          <Field label="Where the figures came from (optional)" htmlFor="act-note" hint="For example: Microsoft invoice 1042.">
            <input id="act-note" className="acp-input" value={figures.note} maxLength={300} onChange={(e) => setFigures({ ...figures, note: e.target.value })} />
          </Field>
          <Problem error={problem} />
          <div className="acp-row">
            <Button type="submit" variant="primary" disabled={busy} data-testid="save-month">
              Save this month
            </Button>
            {saved ? (
              <span role="status" className="acp-muted" data-testid="month-saved">
                {saved}
              </span>
            ) : null}
          </div>
        </form>
      ) : null}
      {loading && !data ? <Spinner label="Loading" /> : null}
      {error ? <LoadProblem error={error} onRetry={reload} /> : null}
      {data ? (
        <Table
          caption="Recorded usage and cost by month"
          empty={<EmptyState title="Nothing recorded yet">Usage and cost appear here once someone records a month.</EmptyState>}
          columns={[
            { key: 'month', header: 'Month', render: (r: ActivityRecord) => monthLabel(r.month) },
            { key: 'uses', header: 'Times used', numeric: true, render: (r: ActivityRecord) => r.uses.toLocaleString('en-US') },
            { key: 'people', header: 'People using it', numeric: true, render: (r: ActivityRecord) => (r.activeUsers === null ? 'N/A' : r.activeUsers.toLocaleString('en-US')) },
            { key: 'cost', header: 'Cost', numeric: true, render: (r: ActivityRecord) => money(r.costMicros, s.currency) },
            { key: 'source', header: 'Where it came from', render: (r: ActivityRecord) => (r.source === 'synthetic-demo' ? 'Made-up example figure' : (r.note ?? (r.source === 'import' ? 'Imported' : 'Typed in'))) },
            { key: 'by', header: 'Recorded', render: (r: ActivityRecord) => `${r.source === 'synthetic-demo' ? '' : `${personName(r.recordedBy)}, `}${day(r.recordedAt)}${r.version > 1 ? ' (corrected)' : ''}` },
          ]}
          rows={rows}
          rowKey={(r) => r.month}
        />
      ) : null}
    </div>
  );
}
