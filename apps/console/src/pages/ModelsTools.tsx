// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Alert, Badge, Button, ErrorState, Spinner, Table, useAsync } from '@acp/ui';
import { api } from '../api';
import { label, relative, usd } from '../format';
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

export function ModelsToolsPage() {
  const s = useSession();
  const models = useAsync(() => api.data<{ models: ModelRow[]; inferenceMode: string; budgetsConfirmed: boolean }>('/api/v1/models'), []);
  const tools = useAsync(() => api.data<ToolRow[]>('/api/v1/tools'), []);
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
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Models &amp; Tools</h1>
          <p className="acp-muted">Model catalogue (aliases to exact provider model IDs) and fixed tool adapters. Edit definitions in Policies → models / tools.</p>
        </div>
      </div>
      {models.data ? (
        <Alert tone="info">
          <p className="acp-small">
            Inference mode: <strong>{models.data.inferenceMode}</strong>. Budgets confirmed: <strong>{models.data.budgetsConfirmed ? 'yes' : 'no'}</strong>. No automatic fallback between models; preflight uses metadata APIs only (the control plane holds no inference permission).
          </p>
        </Alert>
      ) : null}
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
        <Table
          caption="Model catalogue"
          rows={models.data.models}
          rowKey={(m) => m.id}
          columns={[
            {
              key: 'id',
              header: 'Alias',
              render: (m) => (
                <>
                  <code>{m.id}</code>
                  <div className="acp-small acp-muted">{m.displayName}</div>
                </>
              ),
            },
            { key: 'provider', header: 'Provider', render: (m) => (m.provider === 'synthetic-demo' ? <Badge tone="warn">synthetic demo</Badge> : m.provider) },
            { key: 'model', header: 'Model ID', render: (m) => <code className="acp-small">{m.modelId}</code> },
            {
              key: 'meta',
              header: 'Origin / hosting / weights',
              render: (m) => (
                <span className="acp-small">
                  {m.originJurisdiction} / {m.hostingJurisdictions.join(', ')} / {m.weightAvailability}
                  {m.crossRegionInference ? ' · cross-region' : ''}
                </span>
              ),
            },
            {
              key: 'price',
              header: 'Price per 1M tokens (in / out)',
              render: (m) => (
                <span className="acp-small">
                  {usd(m.pricing.inputMicroUsdPerMillionTokens)} / {usd(m.pricing.outputMicroUsdPerMillionTokens)}
                </span>
              ),
            },
            { key: 'enabled', header: 'Enabled', render: (m) => (m.enabled ? <Badge tone="ok">enabled</Badge> : <Badge>disabled</Badge>) },
            {
              key: 'pf',
              header: 'Preflight',
              render: (m) => (m.preflight ? <span className="acp-small">{m.preflight.ok ? <Badge tone="ok">passed</Badge> : <Badge tone="danger">failed</Badge>} {relative(m.preflight.checkedAt)}{m.preflight.stale ? ' (stale)' : ''}</span> : <span className="acp-muted acp-small">not run</span>),
            },
            {
              key: 'usable',
              header: 'Usable',
              render: (m) => (m.usable ? <Badge tone="ok">usable</Badge> : <span title={m.blockedMessage ?? undefined}><Badge tone="warn">{label(m.blockedReason ?? 'blocked')}</Badge></span>),
            },
            {
              key: 'act',
              header: '',
              render: (m) =>
                s.can('models.manage') ? (
                  <Button size="small" disabled={busy === m.id} onClick={() => preflight(m.id)}>
                    {busy === m.id ? 'Checking…' : 'Run preflight'}
                  </Button>
                ) : null,
            },
          ]}
        />
      ) : null}
      {tools.error ? <ErrorState error={tools.error} /> : null}
      {tools.data ? (
        <Table
          caption="Tool catalogue (fixed adapters; no arbitrary HTTP or code)"
          rows={tools.data}
          rowKey={(t) => t.id}
          columns={[
            {
              key: 'id',
              header: 'Tool',
              render: (t) => (
                <>
                  <code>{t.id}</code>
                  <div className="acp-small acp-muted">{t.name}</div>
                </>
              ),
            },
            { key: 'adapter', header: 'Adapter', render: (t) => t.adapter },
            { key: 'cap', header: 'Capability', render: (t) => label(t.capability) },
            { key: 'se', header: 'Side effect', render: (t) => (t.realSideEffect ? <Badge tone="danger">real external effect</Badge> : <Badge>none (inside ACP)</Badge>) },
            { key: 'stages', header: 'Stages', render: (t) => t.stages.join(', ') },
            { key: 'appr', header: 'Approval', render: (t) => (t.approval ? `${t.approval.approverRole}` : '—') },
            { key: 'en', header: 'Enabled', render: (t) => (t.enabled ? <Badge tone="ok">enabled</Badge> : <Badge>disabled</Badge>) },
            { key: 'risk', header: 'Risk', render: (t) => t.risk },
          ]}
        />
      ) : null}
    </div>
  );
}
