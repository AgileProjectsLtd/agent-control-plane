// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { BenefitRecord } from '@acp/contracts';
import { Button, EmptyState, ErrorState, Field, Spinner, Table, useAsync } from '@acp/ui';
import { api, qs } from '../api';
import { BENEFIT_TEXT } from '../agentText';
import { useAgentNames } from '../components/agentNames';
import { personName } from '../components/AgentCard';
import { label, title, usd } from '../format';

const DECISION_TEXT: Record<string, string> = { approve: 'Validated', reject: 'Rejected', request_correction: 'Correction requested' };

function Review({ b, onDone }: { b: BenefitRecord; onDone: () => void }) {
  const [comment, setComment] = useState('');
  const [convert, setConvert] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const nonCash = !b.monetary;
  const decide = async (decision: 'approve' | 'reject' | 'request_correction') => {
    setBusy(true);
    setError(undefined);
    try {
      await api.post(`/api/v1/benefits/${b.benefitId}/validate`, {
        decision,
        comment: comment || undefined,
        convertedAmountMicroUsd: decision === 'approve' && convert !== '' ? Math.round(Number(convert) * 1_000_000) : undefined,
      });
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="acp-stack">
      <div className="filters">
        <Field label="Comment" htmlFor={`c-${b.benefitId}`}>
          <input id={`c-${b.benefitId}`} className="acp-input" value={comment} onChange={(e) => setComment(e.target.value)} />
        </Field>
        {nonCash ? (
          <Field label="Convert to cash (USD, optional)" htmlFor={`v-${b.benefitId}`} hint="Leave empty to keep as non-cash">
            <input id={`v-${b.benefitId}`} type="number" min="0" step="0.01" className="acp-input" value={convert} onChange={(e) => setConvert(e.target.value)} />
          </Field>
        ) : null}
      </div>
      <div className="acp-row">
        <Button size="small" variant="primary" disabled={busy} onClick={() => decide('approve')}>
          Validate
        </Button>
        <Button size="small" disabled={busy} onClick={() => decide('request_correction')}>
          Request correction
        </Button>
        <Button size="small" variant="danger" disabled={busy} onClick={() => decide('reject')}>
          Reject
        </Button>
      </div>
      {error ? <ErrorState error={error} /> : null}
    </div>
  );
}

export function FinancePage() {
  const [state, setState] = useState('claimed');
  const { data, error, loading, reload } = useAsync(() => api.data<BenefitRecord[]>(`/api/v1/benefits${qs({ state })}`), [state]);
  const [open, setOpen] = useState<string>();
  const names = useAgentNames();
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Finance</h1>
          <p className="acp-muted acp-small">Benefits are claimed by owners and count towards validated benefit and ROI only once Finance validates them. Capacity released stays in hours unless you convert it; a claim cannot be validated by the person who made it.</p>
        </div>
        <Field label="State" htmlFor="ben-state">
          <select id="ben-state" className="acp-select" value={state} onChange={(e) => setState(e.target.value)}>
            {['claimed', 'validated', 'rejected', 'correction_requested'].map((x) => (
              <option key={x} value={x}>
                {title(x)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {loading && !data ? <Spinner /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {data ? (
        <Table
          rows={data}
          rowKey={(b) => `${b.benefitId}-${b.version}`}
          empty={<EmptyState title={`No ${label(state)} benefits`} />}
          columns={[
            { key: 'agent', header: 'Agent', sortValue: (b) => names.get(b.agentId) ?? b.agentId, render: (b) => <Link to={`/agents/${b.agentId}`}>{names.get(b.agentId) ?? b.agentId}</Link> },
            { key: 'type', header: 'Type', sortValue: (b) => b.type, render: (b) => BENEFIT_TEXT[b.type] ?? title(b.type) },
            { key: 'period', header: 'Period', sortValue: (b) => b.periodStart, render: (b) => (
                <>
                  <span className="nowrap">{b.periodStart} →</span> <span className="nowrap">{b.periodEnd}</span>
                </>
              ),
            },
            { key: 'qty', header: 'Quantity', numeric: true, render: (b) => `${b.quantity} ${b.unit}` },
            { key: 'amt', header: 'Claimed amount', numeric: true, sortValue: (b) => (b.monetary ? b.amountMicroUsd : null), render: (b) => (b.monetary ? usd(b.amountMicroUsd) : 'Non-cash') },
            {
              key: 'ev',
              header: 'Evidence / assumptions',
              render: (b) => (
                <span className="acp-small cell-wide">
                  {b.evidence}
                  <br />
                  <em>{b.assumptions}</em>
                </span>
              ),
            },
            { key: 'by', header: 'Claimed by', sortValue: (b) => b.createdBy, render: (b) => personName(b.createdBy) },
            {
              key: 'act',
              header: 'Review',
              render: (b) =>
                b.state === 'claimed' ? (
                  open === b.benefitId ? (
                    <Review
                      b={b}
                      onDone={() => {
                        setOpen(undefined);
                        reload();
                      }}
                    />
                  ) : (
                    <Button size="small" onClick={() => setOpen(b.benefitId)}>
                      Review
                    </Button>
                  )
                ) : b.validation ? (
                  <span className="acp-small">
                    {DECISION_TEXT[b.validation.decision] ?? label(b.validation.decision)} by {personName(b.validation.by)}
                  </span>
                ) : (
                  '—'
                ),
            },
          ]}
        />
      ) : null}
    </div>
  );
}
