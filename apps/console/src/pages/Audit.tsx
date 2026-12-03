// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AuditEvent } from '@acp/contracts';
import { Badge, Button, EmptyState, ErrorState, Field, Spinner, Table, dataRefresh } from '@acp/ui';
import { api, download, qs } from '../api';
import { useAgentNames } from '../components/agentNames';
import { dateTime, short } from '../format';

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

/** The newest page of events placed above those already listed, without repeating any. */
export function mergeNewest(newest: AuditEvent[], listed: AuditEvent[]): AuditEvent[] {
  const seen = new Set(listed.map((e) => e.eventId));
  return [...newest.filter((e) => !seen.has(e.eventId)), ...listed];
}

export function AuditPage() {
  const names = useAgentNames();
  const [filters, setFilters] = useState({ from: daysAgo(6), to: today(), agentId: '', action: '' });
  const [applied, setApplied] = useState(filters);
  const [rows, setRows] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  // Whether "Load more" has added older pages below the first one.
  const extended = useRef(false);
  const load = useCallback(async (more: boolean, from?: string) => {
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
  }, [applied]);
  useEffect(() => {
    load(false);
  }, [load]);
  // Background refresh re-reads the newest page. Older pages the reader has loaded stay where they are,
  // with new events added above them.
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
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Audit</h1>
          <p className="acp-muted acp-small">AWS actions taken outside Agent Control Plane are in CloudTrail, not here.</p>
        </div>
        <Button onClick={() => download(`/api/v1/audit-export${qs(applied)}`, 'acp-audit.csv').catch(setError)}>Export CSV</Button>
      </div>
      <form
        className="filters"
        role="search"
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
        <Field label="Agent ID" htmlFor="au-agent">
          <input id="au-agent" className="acp-input" value={filters.agentId} onChange={(e) => setFilters({ ...filters, agentId: e.target.value.trim() })} />
        </Field>
        <Field label="Action" htmlFor="au-action">
          <input id="au-action" className="acp-input" value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value.trim() })} placeholder="e.g. config.activate" />
        </Field>
        <div>
          <Button type="submit" variant="primary">
            Apply filters
          </Button>
        </div>
      </form>
      {error ? <ErrorState error={error} /> : null}
      <Table
        rows={rows}
        rowKey={(e) => e.eventId}
        empty={loading ? <Spinner /> : <EmptyState title="No audit events for these filters" />}
        columns={[
          { key: 'at', header: 'When', render: (e) => dateTime(e.at) },
          { key: 'actor', header: 'Actor', render: (e) => <span className="acp-small">{e.actor.type}: {short(e.actor.id, 48)}</span> },
          { key: 'action', header: 'Action', render: (e) => <code className="acp-small nowrap">{e.action}</code> },
          { key: 'target', header: 'Target', render: (e) => <span className="acp-small">{e.target.type}: {short(e.target.id, 32)}</span> },
          { key: 'outcome', header: 'Outcome', render: (e) => <Badge tone={e.outcome === 'success' ? 'ok' : e.outcome === 'denied' ? 'danger' : 'warn'}>{e.outcome}</Badge> },
          { key: 'reason', header: 'Reason', render: (e) => e.reason ?? '—' },
          { key: 'agent', header: 'Agent', render: (e) => (e.agentId ? <Link to={`/agents/${e.agentId}`}>{names.get(e.agentId) ?? e.agentId}</Link> : '—') },
          {
            key: 'hash',
            header: 'Before → after',
            render: (e) => (e.beforeHash || e.afterHash ? <code className="acp-small">{short(e.beforeHash, 8)} → {short(e.afterHash, 8)}</code> : '—'),
          },
        ]}
      />
      {cursor ? (
        <Button disabled={loading} onClick={() => load(true, cursor)}>
          Load more
        </Button>
      ) : null}
    </div>
  );
}
