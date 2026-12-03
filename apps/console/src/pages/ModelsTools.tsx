// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { RISK_LEVELS } from '@acp/contracts';
import { Alert, Badge, Button, Chip, ErrorState, Icon, Spinner, Table, useAsync } from '@acp/ui';
import { api } from '../api';
import { label, relative, usd } from '../format';
import { SortControl, ViewSwitch, sortRows, useView, type SortOption, type SortState } from '../components/view';
import { useSession } from '../session';

interface ModelRow {
  id: string;
  displayName?: string;
  provider: string;
  modelId: string;
  inferenceRegion: string;
  crossRegionInference?: boolean;
  originJurisdiction: string;
  hostingJurisdictions: string[];
  weightAvailability: string;
  enabled: boolean;
  pricing: { inputMicroUsdPerMillionTokens: number | null; outputMicroUsdPerMillionTokens: number | null; effectiveDate: string | null };
  preflight: { ok: boolean; checkedAt: string; stale: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> } | null;
  usable: boolean;
  blockedReason: string | null;
  blockedMessage: string | null;
}

interface ToolRow {
  id: string;
  name: string;
  adapter: string;
  capability: string;
  stages: string[];
  enabled: boolean;
  realSideEffect: boolean;
  risk: string;
  approval?: { approverRole: string; ttlSeconds?: number };
}

const MODEL_SORTS: Array<SortOption<ModelRow>> = [
  { id: 'name', label: 'Name', value: (m) => m.displayName ?? m.id },
  { id: 'provider', label: 'Provider', value: (m) => m.provider },
  { id: 'in', label: 'Input price', value: (m) => m.pricing.inputMicroUsdPerMillionTokens, numeric: true },
  { id: 'out', label: 'Output price', value: (m) => m.pricing.outputMicroUsdPerMillionTokens, numeric: true },
];
const RISK_RANK: Record<string, number> = Object.fromEntries(RISK_LEVELS.map((r, i) => [r, i]));
const TOOL_SORTS: Array<SortOption<ToolRow>> = [
  { id: 'name', label: 'Name', value: (t) => t.name },
  { id: 'capability', label: 'Capability', value: (t) => t.capability },
  { id: 'risk', label: 'Risk', value: (t) => RISK_RANK[t.risk] ?? t.risk, numeric: true },
];

function Preflight({ m }: { m: ModelRow }) {
  if (!m.preflight) return <span className="acp-muted acp-small">Preflight not run</span>;
  return (
    <span className="acp-small">
      {m.preflight.ok ? <Badge tone="ok">preflight passed</Badge> : <Badge tone="danger">preflight failed</Badge>} {relative(m.preflight.checkedAt)}
      {m.preflight.stale ? ' (stale)' : ''}
    </span>
  );
}

const usable = (m: ModelRow) =>
  m.usable ? (
    <Badge tone="ok">usable</Badge>
  ) : (
    <span title={m.blockedMessage ?? undefined}>
      <Badge tone="warn">{label(m.blockedReason ?? 'blocked')}</Badge>
    </span>
  );

export function ModelsToolsPage() {
  const s = useSession();
  const models = useAsync(() => api.data<{ models: ModelRow[]; inferenceMode: string; budgetsConfirmed: boolean }>('/api/v1/models'), []);
  const tools = useAsync(() => api.data<ToolRow[]>('/api/v1/tools'), []);
  const [view, setView] = useView('acp.catalogue.view');
  const [modelSort, setModelSort] = useState<SortState>({ key: 'name', dir: 'asc' });
  const [toolSort, setToolSort] = useState<SortState>({ key: 'name', dir: 'asc' });
  const [busy, setBusy] = useState<string>();
  const [result, setResult] = useState<{ id: string; ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }>();
  const [error, setError] = useState<unknown>();
  const preflight = async (id: string) => {
    setBusy(id);
    setError(undefined);
    try {
      const r = await api.post<{ ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }>(`/api/v1/models/${id}/preflight`);
      setResult({ id, ...r.data });
      models.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(undefined);
    }
  };
  const runPreflight = (m: ModelRow) =>
    s.can('models.manage') ? (
      <Button size="small" disabled={busy === m.id} onClick={() => preflight(m.id)}>
        {busy === m.id ? 'Checking…' : 'Run preflight'}
      </Button>
    ) : null;
  const price = (v: number | null) => usd(v);
  return (
    <div>
      <div className="page-head">
        <h1>Models &amp; Tools</h1>
        <ViewSwitch view={view} onChange={setView} />
      </div>
      <div className="acp-stack">
        {error ? <ErrorState error={error} /> : null}
        {result ? (
          <Alert tone={result.ok ? 'ok' : 'warn'} role="status">
            <p>
              Preflight for <code>{result.id}</code>: {result.ok ? 'passed' : 'failed'}
            </p>
            <ul>
              {result.checks.map((c) => (
                <li key={c.name}>
                  {c.ok ? '✓' : '✗'} {c.name}: {c.detail}
                </li>
              ))}
            </ul>
          </Alert>
        ) : null}
        {models.loading && !models.data ? <Spinner /> : null}
        {models.error ? <ErrorState error={models.error} onRetry={models.reload} /> : null}
        {models.data ? (
          <section aria-labelledby="models-title">
            <div className="section-title">
              <div>
                <h2 id="models-title">
                  Models <span className="count-pill">{models.data.models.length}</span>
                </h2>
                <p className="meta-line">
                  <span>Inference mode: {models.data.inferenceMode}</span>
                  <span>Budgets confirmed: {models.data.budgetsConfirmed ? 'yes' : 'no'}</span>
                  <span>No automatic fallback between models</span>
                </p>
              </div>
              {view === 'cards' ? (
                <div className="acp-row">
                  <SortControl label="Sort models by" options={MODEL_SORTS} sort={modelSort} onChange={setModelSort} testId="model-sort" />
                </div>
              ) : null}
            </div>
            {view === 'cards' ? (
              <div className="cat-grid">
                {sortRows(models.data.models, MODEL_SORTS, modelSort).map((m) => (
                  <article key={m.id} className="cat-card" data-testid="model-card">
                    <div className="cat-card__head">
                      <span className="cat-card__icon">
                        <Icon name="cpu" size={22} />
                      </span>
                      <div className="cat-card__title">
                        <h3>{m.displayName ?? m.id}</h3>
                        <code>{m.id}</code>
                      </div>
                      {usable(m)}
                    </div>
                    <div className="cat-card__price">
                      <div>
                        <span>Input / 1M tokens</span>
                        <strong>{price(m.pricing.inputMicroUsdPerMillionTokens)}</strong>
                      </div>
                      <div>
                        <span>Output / 1M tokens</span>
                        <strong>{price(m.pricing.outputMicroUsdPerMillionTokens)}</strong>
                      </div>
                    </div>
                    <dl className="cat-card__facts">
                      <dt>Provider</dt>
                      <dd>{m.provider}</dd>
                      <dt>Model ID</dt>
                      <dd>
                        <code>{m.modelId}</code>
                      </dd>
                      <dt>Hosting</dt>
                      <dd>
                        {m.hostingJurisdictions.join(', ')} · origin {m.originJurisdiction}
                        {m.crossRegionInference ? ' · cross-region' : ''}
                      </dd>
                      <dt>Weights</dt>
                      <dd>{label(m.weightAvailability)}</dd>
                    </dl>
                    <div className="cat-card__foot">
                      <Preflight m={m} />
                      {runPreflight(m)}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <Table
                rows={models.data.models}
                rowKey={(m) => m.id}
                defaultSort={{ key: 'id', dir: 'asc' }}
                columns={[
                  {
                    key: 'id',
                    header: 'Model',
                    sortValue: (m) => m.displayName ?? m.id,
                    render: (m) => (
                      <>
                        <strong>{m.displayName ?? m.id}</strong>
                        <div className="acp-small acp-muted">
                          <code>{m.id}</code>
                        </div>
                      </>
                    ),
                  },
                  { key: 'provider', header: 'Provider', sortValue: (m) => m.provider, render: (m) => m.provider },
                  { key: 'model', header: 'Model ID', sortValue: (m) => m.modelId, render: (m) => <code className="acp-small">{m.modelId}</code> },
                  { key: 'host', header: 'Hosting', sortValue: (m) => m.hostingJurisdictions.join(', '), render: (m) => <span className="acp-small">{m.hostingJurisdictions.join(', ')}</span> },
                  { key: 'in', header: 'Input / 1M', numeric: true, sortValue: (m) => m.pricing.inputMicroUsdPerMillionTokens, render: (m) => price(m.pricing.inputMicroUsdPerMillionTokens) },
                  { key: 'out', header: 'Output / 1M', numeric: true, sortValue: (m) => m.pricing.outputMicroUsdPerMillionTokens, render: (m) => price(m.pricing.outputMicroUsdPerMillionTokens) },
                  { key: 'pf', header: 'Preflight', sortValue: (m) => m.preflight?.checkedAt, render: (m) => <Preflight m={m} /> },
                  { key: 'usable', header: 'Status', sortValue: (m) => (m.usable ? 'usable' : (m.blockedReason ?? 'blocked')), render: usable },
                  { key: 'act', header: '', render: runPreflight },
                ]}
              />
            )}
          </section>
        ) : null}
        {tools.error ? <ErrorState error={tools.error} /> : null}
        {tools.data ? (
          <section aria-labelledby="tools-title">
            <div className="section-title">
              <div>
                <h2 id="tools-title">
                  Tools <span className="count-pill">{tools.data.length}</span>
                </h2>
                <p className="meta-line">
                  <span>Fixed adapters only: no arbitrary HTTP or code</span>
                </p>
              </div>
              {view === 'cards' ? (
                <div className="acp-row">
                  <SortControl label="Sort tools by" options={TOOL_SORTS} sort={toolSort} onChange={setToolSort} testId="tool-sort" />
                </div>
              ) : null}
            </div>
            {view === 'cards' ? (
              <div className="cat-grid">
                {sortRows(tools.data, TOOL_SORTS, toolSort).map((t) => (
                  <article key={t.id} className="cat-card" data-testid="tool-card">
                    <div className="cat-card__head">
                      <span className={`cat-card__icon ${t.approval ? 'cat-card__icon--amber' : 'cat-card__icon--violet'}`}>
                        <Icon name={t.approval ? 'approve' : 'plug'} size={22} />
                      </span>
                      <div className="cat-card__title">
                        <h3>{t.name}</h3>
                        <code>{t.id}</code>
                      </div>
                      {t.enabled ? <Badge tone="ok">enabled</Badge> : <Badge>disabled</Badge>}
                    </div>
                    <dl className="cat-card__facts">
                      <dt>Capability</dt>
                      <dd>{label(t.capability)}</dd>
                      <dt>Adapter</dt>
                      <dd>{t.adapter}</dd>
                      <dt>Stages</dt>
                      <dd>{t.stages.join(', ')}</dd>
                      <dt>Risk</dt>
                      <dd>{t.risk}</dd>
                    </dl>
                    <div className="cat-card__foot">
                      {t.realSideEffect ? <Badge tone="danger">real external effect</Badge> : <Badge>no external effect</Badge>}
                      {t.approval ? (
                        <Chip tone="warn">
                          <Icon name="approve" size={14} />
                          needs {t.approval.approverRole} approval
                        </Chip>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <Table
                rows={tools.data}
                rowKey={(t) => t.id}
                defaultSort={{ key: 'id', dir: 'asc' }}
                columns={[
                  {
                    key: 'id',
                    header: 'Tool',
                    sortValue: (t) => t.name,
                    render: (t) => (
                      <>
                        <strong>{t.name}</strong>
                        <div className="acp-small acp-muted">
                          <code>{t.id}</code>
                        </div>
                      </>
                    ),
                  },
                  { key: 'cap', header: 'Capability', sortValue: (t) => t.capability, render: (t) => label(t.capability) },
                  { key: 'adapter', header: 'Adapter', sortValue: (t) => t.adapter, render: (t) => t.adapter },
                  { key: 'se', header: 'Side effect', sortValue: (t) => (t.realSideEffect ? 1 : 0), render: (t) => (t.realSideEffect ? <Badge tone="danger">real external effect</Badge> : <Badge>none</Badge>) },
                  { key: 'stages', header: 'Stages', sortValue: (t) => t.stages.join(', '), render: (t) => t.stages.join(', ') },
                  { key: 'appr', header: 'Approval', sortValue: (t) => t.approval?.approverRole, render: (t) => (t.approval ? `${t.approval.approverRole}` : '—') },
                  { key: 'en', header: 'Enabled', sortValue: (t) => (t.enabled ? 1 : 0), render: (t) => (t.enabled ? <Badge tone="ok">enabled</Badge> : <Badge>disabled</Badge>) },
                  { key: 'risk', header: 'Risk', sortValue: (t) => RISK_RANK[t.risk] ?? t.risk, render: (t) => t.risk },
                ]}
              />
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
