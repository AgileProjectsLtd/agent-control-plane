// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import type { ConfigDocumentMeta } from '@acp/contracts';
import { Alert, Badge, Button, EmptyState, ErrorState, Field, Spinner, Table, useAsync } from '@acp/ui';
import { api, download, issuesOf } from '../api';
import { activationPermitted } from '../configAccess';
import { dateTime, short } from '../format';
import { MarkdownDocument } from '../markdown';
import { useSession } from '../session';
import { IssueList } from './Agents';
import { PolicyBuilder } from './PolicyBuilder';

interface ActiveDoc {
  meta: ConfigDocumentMeta;
  markdown: string;
  manifestRevision: number;
}
interface ValidationReport {
  valid: boolean;
  issues: Array<{ path: string; message: string; severity: string }>;
  impact: { affectedAgents: string[]; summary: string[] };
  diff: Array<{ docId: string; lines: Array<{ op: ' ' | '+' | '-'; text: string }> }>;
}

function Editor({ docId, onActivated }: { docId: string; onActivated: () => void }) {
  const s = useSession();
  const active = useAsync(() => api.data<ActiveDoc>(`/api/v1/config/${docId}`), [docId]);
  const history = useAsync(() => api.data<ConfigDocumentMeta[]>(`/api/v1/config/${docId}/revisions`), [docId]);
  const [markdown, setMarkdown] = useState('');
  const [draft, setDraft] = useState<ConfigDocumentMeta>();
  const [report, setReport] = useState<ValidationReport>();
  const [syntax, setSyntax] = useState<{ valid: boolean; issues: Array<{ path: string; message: string; severity?: string }> }>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  // Load the active text, but never overwrite unsaved edits when data refreshes in the background.
  const loaded = useRef<{ hash?: string; text: string }>({ text: '' });
  useEffect(() => {
    if (!active.data) return;
    const hash = active.data.meta.hash;
    if (loaded.current.hash === hash) return;
    const previous = loaded.current.text;
    const next = active.data.markdown;
    setMarkdown((current) => (current === previous ? next : current));
    loaded.current = { hash, text: next };
  }, [active.data]);
  const step = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const checkSyntax = () =>
    step(async () => {
      setSyntax((await api.post<{ valid: boolean; issues: ValidationReport['issues'] }>(`/api/v1/config/${docId}/validate`, { markdown })).data);
    });
  const upload = () =>
    step(async () => {
      setReport(undefined);
      setDraft(undefined);
      const r = await api.post<{ meta: ConfigDocumentMeta }>(`/api/v1/config/${docId}/revisions`, { markdown });
      setDraft(r.data.meta);
      setReport((await api.post<ValidationReport>(`/api/v1/config/${docId}/validate`, { revision: r.data.meta.revision })).data);
      history.reload();
    });
  const activate = () =>
    step(async () => {
      if (!draft || !active.data) return;
      try {
        const m = await api.post<{ revision: number }>(`/api/v1/config/${docId}/activate`, { revision: draft.revision, expectedManifestRevision: active.data.manifestRevision });
        setDone(`Activated revision ${draft.revision}; configuration manifest is now revision ${m.data.revision}.`);
        setDraft(undefined);
        setReport(undefined);
        active.reload();
        history.reload();
        onActivated();
      } catch (e) {
        if ((e as { status?: number }).status === 409) {
          active.reload();
          throw Object.assign(e as object, { message: `${(e as Error).message}. The configuration changed since you loaded it — review the latest active revision and try again.` });
        }
        throw e;
      }
    });
  if (active.loading && !active.data) return <Spinner label="Loading document" />;
  if (active.error) return <ErrorState error={active.error} />;
  const canWrite = s.can('config.write');
  const canActivate = activationPermitted(s.can, docId);
  const parseIssues = issuesOf(error);
  return (
    <div className="acp-stack">
      <div className="acp-row acp-small acp-muted">
        Active revision {active.data!.meta.revision} · <code>{short(active.data!.meta.hash, 16)}</code> · by {active.data!.meta.author} · {dateTime(active.data!.meta.createdAt)} · manifest rev {active.data!.manifestRevision}
      </div>
      <div className="acp-split">
        <Field label={`${docId}.md`} htmlFor="cfg-editor" hint="Only structured YAML front matter is enforced; the Markdown body is documentation.">
          <textarea id="cfg-editor" className="acp-textarea" value={markdown} onChange={(e) => setMarkdown(e.target.value)} readOnly={!canWrite} spellCheck={false} />
        </Field>
        <section className="acp-card" aria-label="Rendered preview">
          <h3>Preview</h3>
          <MarkdownDocument source={markdown} />
        </section>
      </div>
      {canWrite ? (
        <div className="acp-row">
          <Button disabled={busy} onClick={checkSyntax}>
            Check syntax
          </Button>
          <Button variant="primary" disabled={busy || markdown === active.data!.markdown} onClick={upload}>
            Upload draft &amp; validate
          </Button>
          {draft && report?.valid && canActivate ? (
            <Button variant="primary" disabled={busy} onClick={activate} data-testid="activate-config">
              Activate revision {draft.revision}
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="acp-small acp-muted">Read-only: your role cannot edit configuration.</p>
      )}
      {done ? (
        <Alert tone="ok" role="status">
          {done}
        </Alert>
      ) : null}
      {syntax ? (
        syntax.valid ? (
          <Alert tone="ok">Syntax and schema valid. Upload a draft to check references and impact.</Alert>
        ) : (
          <IssueList issues={syntax.issues} />
        )
      ) : null}
      {error ? (
        <div className="acp-stack">
          <ErrorState error={error} />
          <IssueList issues={parseIssues} />
          {parseIssues.length ? <p className="acp-small">The document was not stored and cannot be activated.</p> : null}
        </div>
      ) : null}
      {report ? (
        <section className="acp-card" aria-label="Validation report">
          <h3>
            Draft revision {draft?.revision}: {report.valid ? <Badge tone="ok">valid</Badge> : <Badge tone="danger">invalid — cannot activate</Badge>}
          </h3>
          <IssueList issues={report.issues} />
          <h4>Impact preview</h4>
          <ul className="acp-small">
            {report.impact.summary.map((x) => (
              <li key={x}>{x}</li>
            ))}
            <li>Affected registered agents: {report.impact.affectedAgents.join(', ') || 'none'}</li>
          </ul>
          <h4>Diff against active</h4>
          {report.diff.map((d) => (
            <div className="acp-diff" key={d.docId} aria-label={`Diff for ${d.docId}`}>
              {d.lines.map((l, i) => (
                <div key={i} className={l.op === '+' ? 'add' : l.op === '-' ? 'del' : undefined}>
                  {l.op} {l.text}
                </div>
              ))}
            </div>
          ))}
          {report.valid && !canActivate ? <p className="acp-small">Activation requires an authorised approver for this document type.</p> : null}
        </section>
      ) : null}
      <Table
        caption="Revision history"
        rows={history.data ?? []}
        rowKey={(r) => String(r.revision)}
        columns={[
          { key: 'rev', header: 'Revision', numeric: true, render: (r) => r.revision },
          { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'active' ? 'ok' : 'neutral'}>{r.status}</Badge> },
          { key: 'hash', header: 'SHA-256', render: (r) => <code className="acp-small">{short(r.hash, 16)}</code> },
          { key: 'author', header: 'Author', render: (r) => r.author },
          { key: 'at', header: 'Created', render: (r) => dateTime(r.createdAt) },
        ]}
      />
    </div>
  );
}

export function PoliciesPage() {
  const list = useAsync(() => api.get<Array<ConfigDocumentMeta & { latestRevision: number }>>('/api/v1/config'), []);
  const [selected, setSelected] = useState('policy.enterprise-baseline');
  // Policy sets open as rules in plain words. Their Markdown source, like every other document, is edited as text.
  const [source, setSource] = useState(false);
  const [exportError, setExportError] = useState<unknown>();
  const docs = list.data?.data ?? [];
  const isPolicy = docs.find((d) => d.docId === selected)?.kind === 'PolicySet';
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Policies &amp; configuration</h1>
          <p className="acp-muted acp-small">The rules every agent is held to, and the configuration behind them.</p>
        </div>
        <Button onClick={() => download('/api/v1/config-export', 'acp-config.md').catch(setExportError)}>Export all Markdown</Button>
      </div>
      {exportError ? <ErrorState error={exportError} /> : null}
      {list.loading && !list.data ? <Spinner /> : null}
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : null}
      {docs.length ? (
        <>
          <Field label="Document" htmlFor="doc-select">
            <select
              id="doc-select"
              className="acp-select"
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setSource(false);
              }}
              style={{ maxWidth: 420 }}
            >
              {docs.map((d) => (
                <option key={d.docId} value={d.docId}>
                  {d.docId} ({d.kind}, rev {d.revision}
                  {d.latestRevision > d.revision ? `, drafts to ${d.latestRevision}` : ''})
                </option>
              ))}
            </select>
          </Field>
          {isPolicy && !source ? (
            <PolicyBuilder docId={selected} key={selected} onActivated={list.reload} onEditSource={() => setSource(true)} />
          ) : (
            <>
              {isPolicy ? (
                <div className="acp-row">
                  <Button size="small" onClick={() => setSource(false)} data-testid="back-to-rules">
                    Back to the rules
                  </Button>
                  <span className="acp-small acp-muted">Editing the source of this policy. Deny beats require-approval, which beats allow; anything unmatched is denied.</span>
                </div>
              ) : null}
              <Editor docId={selected} key={selected} onActivated={list.reload} />
            </>
          )}
        </>
      ) : list.data ? (
        <EmptyState title="No active configuration" />
      ) : null}
      {isPolicy && source ? (
        <details>
          <summary>Policy examples</summary>
          <pre>{`  - id: model-jurisdiction
    action: model.invoke
    match: {modelOriginJurisdiction: {notIn: [US, GB, EU]}}
    effect: deny
  - id: no-closed-weights
    action: model.invoke
    match: {modelWeightAvailability: {notIn: [open]}}
    effect: deny
  - id: read-only-only
    action: tool.invoke
    match: {capability: {notIn: [read_only]}}
    effect: deny
  - id: outbound-approval
    action: tool.invoke
    match: {capability: external_email}
    effect: require_approval
    approverRole: approver`}</pre>
        </details>
      ) : null}
    </div>
  );
}
