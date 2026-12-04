// SPDX-License-Identifier: Apache-2.0
// Loading a first list of use cases from a spreadsheet: get the template, choose the file or paste the rows,
// see what each row would become and what is wrong with it, then import. Nothing is added until the last step.
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import { LIMITS, USE_CASE_TYPE_LABELS, type OrganisationDocument, type UseCaseImportResult, type UseCaseImportRowResult } from '@acp/contracts';
import { Alert, Badge, Button, EmptyState, Icon, Spinner } from '@acp/ui';
import { ApiError, api, saveFile } from '../api';
import { useWorkspaceView } from '../components/lookups';
import { LoadProblem, Problem } from '../errors';
import { TEMPLATE_COLUMNS, decodeSheet, fileProblem, plainIssue, readSheet, templateCsv, type SheetRow } from '../importSheet';
import { useSession } from '../session';
import { RISK_LABEL, RISK_TONE } from '../words';
import { organisationBody } from './Settings';

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What the server found on checking the rows that could be sent: problems by spreadsheet row. */
interface Checked {
  /** The text and business units the check was made for; a check of anything else is out of date. */
  key: string;
  problems: Map<number, string[]>;
}

/** The rows of a server reply, as problems against spreadsheet rows. `sent` is the rows in the order they were sent. */
export function problemsByLine(sent: readonly SheetRow[], results: readonly UseCaseImportRowResult[]): Map<number, string[]> {
  const lineOf = (requestRow: number) => sent[requestRow - 1]?.line;
  const out = new Map<number, string[]>();
  for (const r of results) {
    const line = lineOf(r.row);
    const problems = r.issues.filter((i) => i.severity !== 'warning').map((i) => plainIssue(i, lineOf));
    if (line !== undefined && problems.length) out.set(line, problems);
  }
  return out;
}

/** What an import did, in a sentence or two. */
export function outcomeText(result: UseCaseImportResult, sent: readonly SheetRow[]): { tone: 'ok' | 'warn'; lines: string[] } {
  const added = result.imported === 1 ? '1 use case was added to the register.' : `${result.imported} use cases were added to the register.`;
  if (result.complete) {
    const live = sent.filter((r) => r.inUse).length;
    return { tone: 'ok', lines: [added, ...(live ? [`${live === 1 ? '1 is' : `${live} are`} recorded as in use and not yet approved, so ${live === 1 ? 'it shows' : 'they show'} as needing approval.`] : [])] };
  }
  const failed = result.rows.find((r) => r.outcome === 'failed');
  const untried = result.rows.filter((r) => r.outcome === 'not_attempted').length;
  const line = failed ? sent[failed.row - 1]?.line : undefined;
  return {
    tone: 'warn',
    lines: [
      result.imported ? added : 'Nothing was added to the register.',
      `${line !== undefined ? `Row ${line}` : 'One row'} could not be saved${untried ? `, and ${count(untried, 'row')} after it ${untried === 1 ? 'was' : 'were'} not tried` : ''}.`,
      'To finish, choose the same file again: rows that are already in the register are marked, and the rest can be imported.',
    ],
  };
}

export function UseCaseImportPage() {
  const s = useSession();
  const view = useWorkspaceView();
  const units = view.data?.organisation.businessUnits;
  const [text, setText] = useState('');
  const [source, setSource] = useState('');
  const [pasted, setPasted] = useState('');
  const [fileError, setFileError] = useState<string>();
  const [checked, setChecked] = useState<Checked>();
  const [checkError, setCheckError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [done, setDone] = useState<{ result: UseCaseImportResult; sent: SheetRow[] }>();
  const [unitsAdded, setUnitsAdded] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const sheet = useMemo(() => (text && units ? readSheet(text, units) : undefined), [text, units]);
  const sendable = useMemo(() => sheet?.rows.filter((r) => r.request) ?? [], [sheet]);
  const key = useMemo(() => JSON.stringify([text, units?.map((u) => u.id)]), [text, units]);

  // The server checks the rows that read cleanly here: names already in the register, limits, and anything
  // this page does not know about. Nothing is written.
  useEffect(() => {
    if (!sendable.length || done) return;
    let stale = false;
    setCheckError(undefined);
    api
      .post<UseCaseImportResult>('/api/v1/use-cases/import', { check: true, useCases: sendable.map((r) => r.request) })
      .then((r) => {
        if (!stale) setChecked({ key, problems: problemsByLine(sendable, r.data.rows) });
      })
      .catch((e: unknown) => {
        if (!stale) setCheckError(e);
      });
    return () => {
      stale = true;
    };
  }, [key, sendable, done]);

  const read = (value: string, from: string) => {
    setDone(undefined);
    setError(undefined);
    setFileError(undefined);
    setChecked(undefined);
    setUnitsAdded(false);
    setSource(from);
    setText(value);
  };
  const chooseFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const problem = fileProblem(file);
    if (problem) {
      read('', '');
      setFileError(problem);
      return;
    }
    read(decodeSheet(new Uint8Array(await file.arrayBuffer())), file.name);
  };
  const startAgain = () => {
    read('', '');
    setPasted('');
    if (fileInput.current) fileInput.current.value = '';
  };

  const addUnits = async () => {
    if (!view.data || !sheet) return;
    const org = view.data.organisation;
    const built = organisationBody(org.name, org.currency, [...org.businessUnits, ...sheet.missingUnits.map((name) => ({ id: '', name }))], view.data.organisationRevision);
    if ('problem' in built) return setError(new Error(built.problem));
    setBusy(true);
    setError(undefined);
    try {
      await api.put<{ organisation: OrganisationDocument; revision: number }>('/api/v1/organisation', built.body);
      setUnitsAdded(true);
      view.reload();
      s.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const upToDate = checked?.key === key;
  const checking = sendable.length > 0 && !upToDate && !checkError;
  const serverProblems = upToDate ? checked.problems : new Map<number, string[]>();
  const problemsOf = (r: SheetRow): string[] => [...r.problems, ...(serverProblems.get(r.line) ?? [])];
  const ready = upToDate ? sendable.filter((r) => !serverProblems.has(r.line)) : [];
  const total = sheet?.rows.length ?? 0;
  const needFixing = total - ready.length;

  const runImport = async () => {
    setBusy(true);
    setError(undefined);
    const sent = ready;
    try {
      const r = await api.post<UseCaseImportResult>('/api/v1/use-cases/import', { useCases: sent.map((x) => x.request) });
      setDone({ result: r.data, sent });
      s.refresh();
    } catch (e) {
      // Something changed between the check and the import (a colleague added one of these, say): show the rows again.
      const rows = e instanceof ApiError ? (e.details as { rows?: UseCaseImportRowResult[] } | undefined)?.rows : undefined;
      if (rows) setChecked({ key, problems: problemsByLine(sent, rows) });
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (!s.canEverywhere('usecases.write')) {
    return (
      <div>
        <p className="crumb">
          <Link to="/use-cases">
            <Icon name="arrow" size={14} /> Use cases
          </Link>
        </p>
        <EmptyState
          title="Importing a list is for the IT lead"
          action={
            s.can('usecases.write') ? (
              <Link className="acp-btn acp-btn--primary" to="/use-cases/new">
                Add a use case
              </Link>
            ) : undefined
          }
        >
          A whole list is loaded by the person who looks after the register. {s.can('usecases.write') ? 'You can add the use cases you own one at a time.' : 'Ask them to add yours, or to give you a role that can.'}
        </EmptyState>
      </div>
    );
  }
  if (view.loading && !view.data) return <Spinner label="Loading" />;
  if (view.error) return <LoadProblem error={view.error} onRetry={view.reload} />;

  const outcome = done ? outcomeText(done.result, done.sent) : undefined;
  return (
    <div className="import-page" data-testid="import-page">
      <p className="crumb">
        <Link to="/use-cases">
          <Icon name="arrow" size={14} /> Use cases
        </Link>
      </p>
      <div className="page-head">
        <div>
          <h1>Import from a spreadsheet</h1>
          <p className="acp-muted">Load a list of the AI your organisation already uses, or is thinking about, in one go. Up to {LIMITS.importRows} rows at a time. Nothing is added until you press Import.</p>
        </div>
      </div>

      {done && outcome ? (
        <section className="acp-card acp-stack" data-testid="import-result" data-imported={done.result.imported}>
          <h2>{done.result.complete ? 'Done' : 'Not everything was imported'}</h2>
          <Alert tone={outcome.tone} role="status">
            {outcome.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </Alert>
          <div className="acp-row">
            <Link className="acp-btn acp-btn--primary" to="/use-cases" data-testid="import-open-register">
              Open the register
            </Link>
            <Button onClick={startAgain}>Import another list</Button>
          </div>
        </section>
      ) : (
        <>
          <section className="acp-card acp-stack" aria-labelledby="import-step-1">
            <h2 id="import-step-1">1. Get the template</h2>
            <p className="acp-muted">A spreadsheet with the right headings and two example rows. Open it in Excel or any spreadsheet, and put one use case on each row. If you already keep a list, you can add these headings to it instead.</p>
            <div>
              <Button onClick={() => saveFile('ai-use-cases-template.csv', templateCsv(), 'text/csv')} data-testid="download-template">
                <Icon name="download" size={16} />
                Download the template
              </Button>
            </div>
            <details className="import-columns">
              <summary>What goes in each column</summary>
              <dl>
                {TEMPLATE_COLUMNS.map((c) => (
                  <div key={c.key}>
                    <dt>{c.heading}</dt>
                    <dd>{c.accepts}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </section>

          <section className="acp-card acp-stack" aria-labelledby="import-step-2">
            <h2 id="import-step-2">2. Choose your file, or paste the rows</h2>
            <p className="acp-muted">Save the spreadsheet as CSV and choose it here. Or select the rows in your spreadsheet, including the row of headings, copy them and paste them into the box.</p>
            <div className="import-source">
              <div>
                <label className="use-case-form__label" htmlFor="import-file">
                  A CSV file
                </label>
                <input id="import-file" ref={fileInput} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" onChange={(e) => void chooseFile(e)} data-testid="import-file" />
              </div>
              <div>
                <label className="use-case-form__label" htmlFor="import-paste">
                  Or rows copied from a spreadsheet
                </label>
                <textarea id="import-paste" className="acp-input import-paste" value={pasted} onChange={(e) => setPasted(e.target.value)} spellCheck={false} data-testid="import-paste" />
                <div>
                  <Button disabled={!pasted.trim()} onClick={() => read(pasted, 'the pasted rows')} data-testid="import-read-paste">
                    Read these rows
                  </Button>
                </div>
              </div>
            </div>
            {fileError ? (
              <Alert tone="danger" role="alert">
                <p>{fileError}</p>
              </Alert>
            ) : null}
          </section>

          {sheet ? (
            <section className="acp-card acp-stack" aria-labelledby="import-step-3" data-testid="import-preview">
              <h2 id="import-step-3">3. Check the rows and import</h2>
              {sheet.problems.length ? (
                <Alert tone="danger" role="alert">
                  {sheet.problems.map((p) => (
                    <p key={p}>{p}</p>
                  ))}
                </Alert>
              ) : (
                <>
                  <p data-testid="import-summary" role="status">
                    {checking ? (
                      <Spinner label="Checking the rows" />
                    ) : (
                      <>
                        <strong>
                          {count(total, 'row')} read from {source}.
                        </strong>{' '}
                        {needFixing === 0 ? (total === 1 ? 'It is ready to import.' : 'All are ready to import.') : `${ready.length === 0 ? 'None' : ready.length} ${ready.length === 1 ? 'is' : 'are'} ready; ${needFixing} ${needFixing === 1 ? 'needs' : 'need'} fixing.`}
                      </>
                    )}
                  </p>
                  {sheet.examplesSkipped ? <p className="acp-muted acp-small">{count(sheet.examplesSkipped, 'example row')} from the template {sheet.examplesSkipped === 1 ? 'was' : 'were'} left out.</p> : null}
                  {sheet.ignoredHeadings.length ? (
                    <p className="acp-muted acp-small">
                      {sheet.ignoredHeadings.length === 1 ? 'One column was' : 'Some columns were'} not recognised and will be left out: {sheet.ignoredHeadings.map((h) => `“${h}”`).join(', ')}.
                    </p>
                  ) : null}
                  <Problem error={checkError} />

                  {sheet.missingUnits.length ? (
                    <Alert tone="warn" role="status">
                      <p>
                        <strong>{sheet.missingUnits.length === 1 ? 'A business unit in the file is' : 'Some business units in the file are'} not set up yet:</strong> {sheet.missingUnits.join(', ')}.
                      </p>
                      {s.can('organisation.write') ? (
                        <p className="acp-row">
                          <Button disabled={busy} onClick={() => void addUnits()} data-testid="import-add-units">
                            {sheet.missingUnits.length === 1 ? 'Add it to our business units' : `Add all ${sheet.missingUnits.length} to our business units`}
                          </Button>
                          <span className="acp-muted">If one is a different spelling of a unit you already have, correct it in the file instead.</span>
                        </p>
                      ) : (
                        <p>An administrator can add {sheet.missingUnits.length === 1 ? 'it' : 'them'} in Settings. Then choose the file again.</p>
                      )}
                    </Alert>
                  ) : unitsAdded ? (
                    <p className="acp-muted acp-small" role="status" data-testid="import-units-added">
                      The business units were added.
                    </p>
                  ) : null}

                  <div className="acp-table-wrap">
                    <table className="acp-table import-table">
                      <caption>What was read</caption>
                      <thead>
                        <tr>
                          <th scope="col">Row</th>
                          <th scope="col">Use case</th>
                          <th scope="col">Business unit</th>
                          <th scope="col">Owner</th>
                          <th scope="col">Risk</th>
                          <th scope="col">In use</th>
                          <th scope="col">Ready?</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sheet.rows.map((r) => {
                          const problems = problemsOf(r);
                          const waiting = Boolean(r.request) && checking;
                          return (
                            <tr key={r.line} data-testid={`import-row-${r.line}`} data-ready={problems.length === 0 && !waiting ? 'true' : 'false'}>
                              <td>{r.line}</td>
                              <td>
                                <span className="cell-wide">
                                  <strong>{r.name || '—'}</strong>
                                  {r.kind ? <span className="acp-muted acp-small cell-sub">{USE_CASE_TYPE_LABELS[r.kind]}</span> : null}
                                </span>
                              </td>
                              <td>{r.unitName || '—'}</td>
                              <td>{r.ownerName || '—'}</td>
                              <td>{r.risk ? <Badge tone={RISK_TONE[r.risk]}>{RISK_LABEL[r.risk]}</Badge> : '—'}</td>
                              <td>{r.inUse === undefined ? '—' : r.inUse ? 'Yes' : 'Not yet'}</td>
                              <td>
                                {problems.length ? (
                                  <ul className="import-problems">
                                    {problems.map((p) => (
                                      <li key={p}>{p}</li>
                                    ))}
                                  </ul>
                                ) : waiting ? (
                                  <span className="acp-muted">Checking…</span>
                                ) : (
                                  <Badge tone="ok">Ready</Badge>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <Problem error={error} />
                  {!checking && needFixing > 0 ? (
                    <p className="acp-muted" data-testid="import-fix-hint">
                      Correct the {needFixing === 1 ? 'row' : 'rows'} in your spreadsheet and choose the file again{ready.length ? ', or import the rows that are ready now and come back to the rest' : ''}.
                    </p>
                  ) : null}
                  <div className="acp-row">
                    <Button variant="primary" disabled={busy || checking || ready.length === 0} onClick={() => void runImport()} data-testid="import-run">
                      {needFixing > 0 && ready.length > 0 ? `Import only the ${count(ready.length, 'row')} that ${ready.length === 1 ? 'is' : 'are'} ready` : `Import ${count(ready.length || total, 'use case')}`}
                    </Button>
                    <Button onClick={startAgain}>Start again</Button>
                  </div>
                </>
              )}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
