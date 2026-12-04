// SPDX-License-Identifier: Apache-2.0
// Settings: the organisation's details, taking everything away as a file, and deleting the workspace.
import { useEffect, useState, type FormEvent } from 'react';
import { CURRENCIES, type Currency, type OrganisationDocument, type WorkspaceExport, type WorkspaceView } from '@acp/contracts';
import { Alert, Button, Dialog, Field, Icon, Spinner } from '@acp/ui';
import { api, saveFile } from '../api';
import { withBase } from '../base';
import { useAllUseCases, useWorkspaceView } from '../components/lookups';
import { LoadProblem, Problem } from '../errors';
import { useSession } from '../session';
import { setWorkspaceId } from '../workspace';
import { CURRENCY_LABEL } from './Welcome';

export interface UnitRow {
  /** Empty for a unit that has not been saved yet. */
  id: string;
  name: string;
}

/** A short reference for a new business unit, made from its name and different from every reference in use. */
export function unitReference(name: string, taken: ReadonlySet<string>): string {
  let base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  if (!/^[a-z]/.test(base)) base = `unit-${base}`.replace(/-$/, '');
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** The organisation as the API takes it, or what is wrong with what was typed. */
export function organisationBody(name: string, currency: Currency, rows: UnitRow[], expectedRevision: number): { body: { name: string; currency: Currency; businessUnits: Array<{ id: string; name: string }>; expectedRevision: number } } | { problem: string } {
  if (!name.trim()) return { problem: 'Type the name of your organisation.' };
  const kept = rows.filter((r) => r.name.trim());
  if (kept.length === 0) return { problem: 'Keep at least one business unit. A small organisation can use a single one, such as “Whole organisation”.' };
  const names = kept.map((r) => r.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) return { problem: 'Two business units have the same name.' };
  const taken = new Set(kept.map((r) => r.id).filter(Boolean));
  const businessUnits = kept.map((r) => {
    if (r.id) return { id: r.id, name: r.name.trim() };
    const id = unitReference(r.name, taken);
    taken.add(id);
    return { id, name: r.name.trim() };
  });
  return { body: { name: name.trim(), currency, businessUnits, expectedRevision } };
}

function OrganisationForm({ view, onSaved }: { view: WorkspaceView; onSaved: () => void }) {
  const s = useSession();
  const org = view.organisation;
  const { useCases } = useAllUseCases();
  const [name, setName] = useState(org.name);
  const [currency, setCurrency] = useState<Currency>(org.currency);
  const [rows, setRows] = useState<UnitRow[]>(org.businessUnits);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  // Someone else's change (or this person's own save) arrives as a new revision: show it.
  useEffect(() => {
    setName(org.name);
    setCurrency(org.currency);
    setRows(org.businessUnits);
  }, [view.organisationRevision]);
  const inUse = new Set(useCases.map((u) => u.businessUnitId));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const r = organisationBody(name, currency, rows, view.organisationRevision);
    if ('problem' in r) return setError(new Error(r.problem));
    setBusy(true);
    setError(undefined);
    try {
      await api.put<{ organisation: OrganisationDocument; revision: number }>('/api/v1/organisation', r.body);
      setSaved(true);
      onSaved();
      s.refresh();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="acp-card acp-stack" onSubmit={(e) => void submit(e)} data-testid="organisation-form">
      <h2>Your organisation</h2>
      <div className="use-case-form__grid">
        <Field label="Name" htmlFor="org-name">
          <input id="org-name" className="acp-input" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Currency" htmlFor="org-currency" hint="Budgets, costs and benefits are kept in this currency. It cannot be changed once costs or benefits have been recorded.">
          <select id="org-currency" className="acp-select" value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {CURRENCY_LABEL[c]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <fieldset className="choice-set">
        <legend className="use-case-form__label">Business units</legend>
        <p className="acp-hint">The parts of your organisation that use AI, such as departments, sites or schools. Each use case belongs to one.</p>
        <ul className="unit-list">
          {rows.map((row, i) => {
            const used = Boolean(row.id) && inUse.has(row.id);
            return (
              <li key={row.id || `new-${i}`}>
                <label className="acp-visually-hidden" htmlFor={`unit-${i}`}>
                  Business unit {i + 1}
                </label>
                <input id={`unit-${i}`} className="acp-input" value={row.name} maxLength={100} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} data-testid={`unit-${i}`} />
                <Button size="small" variant="ghost" disabled={used || rows.length === 1} title={used ? 'Use cases belong to this business unit, so it cannot be removed' : undefined} onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove ${row.name || `business unit ${i + 1}`}`}>
                  <Icon name="x" size={15} />
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
        <div>
          <Button size="small" onClick={() => setRows([...rows, { id: '', name: '' }])} data-testid="add-unit">
            <Icon name="plus" size={15} />
            Add a business unit
          </Button>
        </div>
      </fieldset>
      <Problem error={error} />
      <div className="acp-row">
        <Button type="submit" variant="primary" disabled={busy} data-testid="save-organisation">
          Save
        </Button>
        {saved ? (
          <span role="status" className="acp-muted" data-testid="organisation-saved">
            Saved.
          </span>
        ) : null}
      </div>
    </form>
  );
}

export function SettingsPage() {
  const s = useSession();
  const { data, error, loading, reload } = useWorkspaceView();
  const [problem, setProblem] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState('');
  const admin = s.can('workspace.admin');

  const exportAll = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const all = await api.data<WorkspaceExport>('/api/v1/workspace/export');
      const stem = all.workspace.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'workspace';
      saveFile(`${stem}-ai-register-${all.exportedAt.slice(0, 10)}.json`, JSON.stringify(all, null, 2), 'application/json');
    } catch (e) {
      setProblem(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      await api.del('/api/v1/workspace', { confirmName: typed.trim() });
      setWorkspaceId(null);
      window.location.assign(withBase('/'));
    } catch (e) {
      setDeleting(false);
      setProblem(e);
      setBusy(false);
    }
  };

  return (
    <div className="acp-stack">
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      {loading && !data ? <Spinner label="Loading settings" /> : null}
      {error ? <LoadProblem error={error} onRetry={reload} /> : null}
      {data && s.can('organisation.write') ? <OrganisationForm view={data} onSaved={reload} /> : null}
      <Problem error={problem} />
      {admin ? (
        <section className="acp-card acp-stack" aria-labelledby="export-title">
          <h2 id="export-title">Take your data with you</h2>
          <p>Download everything this workspace holds as one file: the organisation’s details, every use case, recorded usage and cost, benefits, approvals and people. The audit trail is downloaded from the Audit page.</p>
          <div>
            <Button disabled={busy} onClick={() => void exportAll()} data-testid="export-everything">
              <Icon name="download" size={16} />
              Export everything
            </Button>
          </div>
        </section>
      ) : null}
      {admin && !s.demo && data ? (
        <section className="acp-card acp-stack danger-zone" aria-labelledby="delete-title">
          <h2 id="delete-title">Delete this workspace</h2>
          <p>Deleting removes the register and everything recorded in it, for everyone. Export everything first if you may need it. It cannot be undone from here.</p>
          <div>
            <Button variant="danger" disabled={busy} onClick={() => (setTyped(''), setDeleting(true))} data-testid="delete-workspace">
              Delete this workspace
            </Button>
          </div>
        </section>
      ) : null}
      <Dialog
        open={deleting}
        title="Delete this workspace?"
        onClose={() => setDeleting(false)}
        actions={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" disabled={busy || typed.trim() !== data?.name} onClick={() => void remove()} data-testid="delete-confirm">
              Delete for everyone
            </Button>
          </>
        }
      >
        <Alert tone="danger">
          <p>
            This deletes <strong>{data?.name}</strong> and everything in it for all {data?.counts.members} {data?.counts.members === 1 ? 'person' : 'people'}.
          </p>
        </Alert>
        <Field label={`Type the name of the organisation to confirm: ${data?.name ?? ''}`} htmlFor="delete-name">
          <input id="delete-name" className="acp-input" value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} data-testid="delete-name" />
        </Field>
      </Dialog>
    </div>
  );
}
