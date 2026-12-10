// SPDX-License-Identifier: Apache-2.0
// The audit trail: what people did in this workspace, and when.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AuditEvent } from '@acp/contracts';
import { Badge, Button, EmptyState, Field, Icon, Spinner, Table, dataRefresh } from '@acp/ui';
import { api, download, qs } from '../api';
import { useAllUseCases, usePeople } from '../components/lookups';
import { Problem } from '../errors';
import { dateTime, sentence } from '../format';
import { KNOWN_ACTIONS, actionLabel } from '../words';

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

/** The newest page of events placed above those already listed, without repeating any. */
export function mergeNewest(newest: AuditEvent[], listed: AuditEvent[]): AuditEvent[] {
  const seen = new Set(listed.map((e) => e.eventId));
  return [...newest.filter((e) => !seen.has(e.eventId)), ...listed];
}

const OUTCOME: Record<AuditEvent['outcome'], { label: string; tone: 'ok' | 'danger' | 'warn' }> = { success: { label: 'Done', tone: 'ok' }, denied: { label: 'Refused', tone: 'danger' }, failed: { label: 'Failed', tone: 'warn' } };

/** The reason kept with an entry, in words (a sign-off keeps its decision as its reason). */
export function reasonText(e: Pick<AuditEvent, 'action' | 'reason'>): string {
  if (!e.reason) return '—';
  if (e.action === 'approval.decide') return e.reason === 'approve' ? 'Signed off' : e.reason === 'reject' ? 'Rejected' : sentence(e.reason);
  return sentence(e.reason);
}

export function AuditPage() {
  const { useCases } = useAllUseCases();
  const names = useMemo(() => new Map(useCases.map((u) => [u.useCaseId, u.name])), [useCases]);
  const { personName, members } = usePeople();
  const known = useMemo(() => new Set(members.map((m) => m.userId)), [members]);
  const [filters, setFilters] = useState({ from: daysAgo(29), to: today(), useCaseId: '', action: '' });
  const [applied, setApplied] = useState(filters);
  const [rows, setRows] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  // Whether "Show earlier entries" has added older pages below the first one.
  const extended = useRef(false);
  const load = useCallback(
    async (more: boolean, from?: string) => {
      setLoading(true);
      setError(undefined);
      try {
        const r = await api.get<AuditEvent[]>(`/api/v1/audit${qs({ ...applied, limit: 50, cursor: more ? from : undefined })}`);
        extended.current = more;
        setRows((prev) => (more ? [...prev, ...r.data] : r.data));
        setCursor(r.meta?.nextCursor);
      } catch (e) {
        setError(e);
      } finally {
        setLoading(false);
      }
    },
    [applied],
  );
  useEffect(() => {
    void load(false);
  }, [load]);
  // Background refresh re-reads the newest page. Older pages the reader has loaded stay where they are,
  // with new entries added above them.
  useEffect(() => {
    let alive = true;
    const unsubscribe = dataRefresh.subscribe(async () => {
      try {
        const r = await api.get<AuditEvent[]>(`/api/v1/audit${qs({ ...applied, limit: 50 })}`);
        if (!alive) return undefined;
        if (extended.current) return void setRows((prev) => mergeNewest(r.data, prev));
        setRows(r.data);
        setCursor(r.meta?.nextCursor);
        return undefined;
      } catch (e) {
        return e ?? new Error('refresh failed');
      }
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [applied]);
  const about = (e: AuditEvent) => {
    if (e.useCaseId) return <Link to={`/use-cases/${encodeURIComponent(e.useCaseId)}`}>{names.get(e.useCaseId) ?? 'A use case'}</Link>;
    if (e.target.type === 'member' && known.has(e.target.id)) return personName(e.target.id);
    return '—';
  };
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Audit</h1>
          <p className="acp-muted">What people did in this workspace, and when. It does not record what the AI tools themselves did.</p>
        </div>
        <Button onClick={() => download(`/api/v1/audit-export${qs(applied)}`, 'acp-audit.csv').catch(setError)}>
          <Icon name="download" size={16} />
          Download as a spreadsheet
        </Button>
      </div>
      <form
        className="filters"
        role="search"
        aria-label="Filter the audit trail"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(filters);
        }}
      >
        <Field label="From" htmlFor="au-from">
          <input id="au-from" type="date" className="acp-input" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
        </Field>
        <Field label="To" htmlFor="au-to">
          <input id="au-to" type="date" className="acp-input" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
        </Field>
        <Field label="Use case" htmlFor="au-use-case">
          <select id="au-use-case" className="acp-select" value={filters.useCaseId} onChange={(e) => setFilters({ ...filters, useCaseId: e.target.value })}>
            <option value="">Any</option>
            {useCases.map((u) => (
              <option key={u.useCaseId} value={u.useCaseId}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="What happened" htmlFor="au-action">
          <select id="au-action" className="acp-select" value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })}>
            <option value="">Anything</option>
            {KNOWN_ACTIONS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </Field>
        <div>
          <Button type="submit" variant="primary" data-testid="audit-apply">
            Show
          </Button>
        </div>
      </form>
      <Problem error={error} />
      <Table
        caption="Audit entries, newest first"
        rows={rows}
        rowKey={(e) => e.eventId}
        empty={loading ? <Spinner /> : <EmptyState title="Nothing was recorded in this period">Try a longer period or fewer filters.</EmptyState>}
        columns={[
          { key: 'at', header: 'When', render: (e) => <span className="nowrap">{dateTime(e.at)}</span> },
          { key: 'actor', header: 'Who', render: (e) => (e.actor.type !== 'system' ? personName(e.actor.id) : e.actor.id === 'aws-administrator' ? 'Your AWS administrator' : 'Agent Control Plane') },
          { key: 'action', header: 'What happened', render: (e) => actionLabel(e.action) },
          { key: 'about', header: 'About', render: about },
          { key: 'outcome', header: 'Outcome', render: (e) => <Badge tone={OUTCOME[e.outcome].tone}>{OUTCOME[e.outcome].label}</Badge> },
          { key: 'reason', header: 'Reason or note', render: reasonText },
        ]}
      />
      {cursor ? (
        <div>
          <Button disabled={loading} onClick={() => void load(true, cursor)}>
            Show earlier entries
          </Button>
        </div>
      ) : null}
    </div>
  );
}
