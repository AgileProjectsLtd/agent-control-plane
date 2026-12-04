// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import type { MeResponse } from '@acp/contracts';
import { Alert, Avatar, Button, Field, Icon, Spinner } from '@acp/ui';
import { ApiError, api, forgetInFlight, whenWorkspaceLost, workspaceLost } from './api';
import { websiteUrl, withBase } from './base';
import { completeSignIn, getConfig, getDevUser, listDemoUsers, loadRuntimeConfig, setDevUser, signIn, signOut, type DemoUser } from './auth';
import { makeSession, SessionContext } from './session';
import { DemoBar, DemoGate, Tour, useDemo } from './demo';
import { LoadProblem } from './errors';
import { navFor } from './nav';
import { useBackgroundRefresh } from './refresh';
import { roleList } from './words';
import { entryFor, getWorkspaceId, rememberedWorkspaceId, selectWorkspaceForPage, setWorkspaceId } from './workspace';
import { WelcomePage } from './pages/Welcome';
import { OverviewPage } from './pages/Overview';
import { UseCasesPage } from './pages/UseCases';
import { UseCaseDetailPage } from './pages/UseCaseDetail';
import { UseCaseFormPage } from './pages/UseCaseForm';
import { UseCaseImportPage } from './pages/UseCaseImport';
import { ApprovalsPage } from './pages/Approvals';
import { CostValuePage } from './pages/CostValue';
import { RulesPage } from './pages/Rules';
import { AuditPage } from './pages/Audit';
import { PeoplePage } from './pages/People';
import { SettingsPage } from './pages/Settings';

export const PRODUCT = 'Agent Control Plane';
const Brand = () => (
  <h1 className="brand-title">
    <img src="logo-mark.svg" alt="" width={44} height={44} /> {PRODUCT}
  </h1>
);

function LocalIdentityPicker({ onPick }: { onPick: (u: string) => void }) {
  const [users, setUsers] = useState<DemoUser[]>([]);
  useEffect(() => {
    listDemoUsers().then(setUsers, () => setUsers([]));
  }, []);
  return (
    <main className="signin acp-card" id="main">
      <Brand />
      <Alert tone="warn">
        <p>
          <strong>Test people — not real sign-in.</strong> This console is connected to the local server ({getConfig()?.localLabel}). Everyone and everything on it is made up. Choose who to be.
        </p>
      </Alert>
      <div className="acp-stack signin__list">
        {users.map((u) => (
          <div key={u.userId} style={{ display: 'grid', gap: 6, justifyItems: 'start' }}>
            <span>
              <strong>{u.label}</strong> {u.note ? <span className="acp-muted acp-small">({u.note})</span> : null}
            </span>
            <Button onClick={() => onPick(u.userId)} data-testid={`login-${u.userId}`}>
              Continue as {u.label}
            </Button>
          </div>
        ))}
      </div>
    </main>
  );
}

function IdentitySwitcher() {
  const [users, setUsers] = useState<DemoUser[]>([]);
  useEffect(() => {
    listDemoUsers().then(setUsers, () => setUsers([]));
  }, []);
  return (
    <Field label="Test person (not real sign-in)" htmlFor="dev-identity">
      <select
        id="dev-identity"
        className="acp-select"
        value={getDevUser() ?? ''}
        onChange={(e) => {
          setDevUser(e.target.value);
          // Another person may belong to other organisations: start again from their own list.
          selectWorkspaceForPage(null);
          window.location.assign(withBase('/overview'));
        }}
      >
        {users.map((u) => (
          <option key={u.userId} value={u.userId}>
            {u.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/**
 * Reads who is signed in and enters a workspace when there is one to enter: the one the server answered for,
 * the person's only one, or the one they chose last time. Otherwise the answer carries no workspace and the
 * welcome page is shown.
 */
export async function loadAccount(fetchMe: () => Promise<MeResponse>, opts: { remember: boolean }): Promise<MeResponse> {
  let wanted = opts.remember ? (getWorkspaceId() ?? rememberedWorkspaceId()) : null;
  selectWorkspaceForPage(wanted);
  let me: MeResponse;
  try {
    me = await fetchMe();
  } catch (e) {
    // The remembered workspace is gone, or this person was removed from it: ask again without it.
    if (!wanted || !(workspaceLost(e) || (e instanceof ApiError && (e.status === 404 || e.status === 403)))) throw e;
    wanted = null;
    selectWorkspaceForPage(null);
    me = await fetchMe();
  }
  const entry = entryFor(me, wanted);
  if (entry.kind === 'workspace' && me.workspace?.workspaceId !== entry.workspaceId) {
    selectWorkspaceForPage(entry.workspaceId);
    me = await fetchMe();
  }
  const entered = me.workspace?.workspaceId ?? null;
  if (opts.remember) {
    // An unusable remembered choice is forgotten; a usable one is kept for next time.
    if (entered) setWorkspaceId(entered);
    else if (wanted && !me.workspaces.some((w) => w.workspaceId === wanted)) setWorkspaceId(null);
    else selectWorkspaceForPage(null);
  } else selectWorkspaceForPage(null);
  return me;
}

export function App() {
  const [phase, setPhase] = useState<'loading' | 'signin' | 'pick' | 'ready' | 'error' | 'demo'>('loading');
  const [error, setError] = useState<unknown>();
  const [me, setMe] = useState<MeResponse>();
  /** Shown on the welcome page after the workspace a person was in went away. */
  const [notice, setNotice] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const navigate = useNavigate();

  const readAccount = useCallback(async () => {
    const demo = getConfig()?.mode === 'demo';
    forgetInFlight();
    const r = await loadAccount(async () => (await api.get<MeResponse>('/api/v1/me')).data, { remember: !demo });
    setMe(r);
    return r;
  }, []);

  const loadMe = useCallback(async () => {
    try {
      await readAccount();
      setPhase((p) => (p === 'demo' ? p : 'ready'));
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401 && getConfig()?.mode !== 'demo') setPhase(getConfig()?.mode === 'local' ? 'pick' : 'signin');
      else if (getConfig()?.mode !== 'demo') {
        setError(e);
        setPhase('error');
      }
    }
  }, [readAccount]);

  useEffect(() => {
    (async () => {
      try {
        const cfg = await loadRuntimeConfig();
        if (cfg.mode === 'demo') return setPhase('demo');
        if (cfg.mode === 'local') {
          if (!getDevUser()) return setPhase('pick');
        } else if (!(await completeSignIn())) return setPhase('signin');
        await loadMe();
      } catch (e) {
        setError(e);
        setPhase('error');
      }
    })();
  }, [loadMe]);

  // A request found the workspace gone (the person was removed, or it was deleted): back to their own list.
  const leaving = useRef(false);
  useEffect(
    () =>
      whenWorkspaceLost(() => {
        if (leaving.current || getConfig()?.mode === 'demo') return;
        leaving.current = true;
        setWorkspaceId(null);
        setNotice('You no longer have access to that organisation. It may have been deleted, or an administrator may have removed you.');
        void loadMe().finally(() => {
          leaving.current = false;
        });
      }),
    [loadMe],
  );

  const enter = useCallback(
    async (workspaceId: string) => {
      setWorkspaceId(workspaceId);
      setNotice(undefined);
      setChoosing(false);
      await loadMe();
      navigate('/overview');
    },
    [loadMe, navigate],
  );

  if (phase === 'demo')
    return (
      <DemoGate
        onSession={async () => {
          await readAccount();
        }}
      >
        {me?.workspace ? <Shell me={me} reload={loadMe} onChoose={() => undefined} /> : <Spinner label="Loading" />}
      </DemoGate>
    );
  if (phase === 'loading')
    return (
      <main className="signin" id="main">
        <Spinner label={`Loading ${PRODUCT}`} />
      </main>
    );
  if (phase === 'error')
    return (
      <main className="signin" id="main">
        <Brand />
        <LoadProblem error={error} onRetry={() => window.location.reload()} />
      </main>
    );
  if (phase === 'pick')
    return (
      <LocalIdentityPicker
        onPick={(u) => {
          setDevUser(u);
          selectWorkspaceForPage(null);
          setPhase('loading');
          void loadMe();
        }}
      />
    );
  if (phase === 'signin' || !me)
    return (
      <main className="signin acp-card" id="main" data-testid="sign-in">
        <Brand />
        <p>One place to record the AI your organisation uses: who owns it, what it costs, what it is worth and who approved it.</p>
        <div className="acp-row">
          <Button variant="primary" onClick={() => void signIn()} data-testid="sign-in-button">
            Sign in
          </Button>
          <Button onClick={() => void signIn({ createAccount: true })} data-testid="create-account">
            Create an account
          </Button>
        </div>
        <p className="acp-muted acp-small">An account is free and needs only your email address and a password. You can then set up your organisation, or accept an invitation from a colleague.</p>
      </main>
    );

  if (!me.workspace || choosing)
    return (
      <>
        {getConfig()?.mode === 'local' ? (
          <div className="app__local welcome__switch">
            <IdentitySwitcher />
          </div>
        ) : null}
        <WelcomePage me={me} onEnter={(id) => void enter(id)} onChanged={() => void loadMe()} canSetUp={!me.service.demo} notice={notice} />
      </>
    );

  return <Shell me={me} reload={loadMe} onChoose={() => setChoosing(true)} onSwitch={(id) => void enter(id)} />;
}

function Shell({ me, reload, onChoose, onSwitch }: { me: MeResponse; reload: () => void; onChoose: () => void; onSwitch?: (workspaceId: string) => void }) {
  const demo = useDemo();
  // The demo's figures are fixed and only its visitor changes anything; everywhere else each screen keeps itself current.
  const refresh = useBackgroundRefresh(!demo);
  const [tourOpen, setTourOpen] = useState(false);
  const workspace = me.workspace!;
  const local = getConfig()?.mode === 'local';
  const session = makeSession(me, workspace, { refresh: reload, local, demo: Boolean(demo) });
  const nav = navFor(workspace.permissions);
  const others = me.workspaces.filter((w) => w.workspaceId !== workspace.workspaceId);

  return (
    <SessionContext.Provider value={session}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <div className="app">
        <aside className="app__side">
          {demo ? (
            // In the demo the logo leads back to the website the visitor came from; Overview is one tap away in the navigation.
            <a className="app__brand" href={websiteUrl(getConfig()?.homeUrl)} title={`Back to the ${PRODUCT} website`} aria-label={`${PRODUCT} website`} data-testid="brand-website">
              <img src="logo-mark-dark.svg" alt="" /> <span>{PRODUCT}</span>
            </a>
          ) : (
            <a className="app__brand" href={withBase('/overview')}>
              <img src="logo-mark-dark.svg" alt="" /> <span>{PRODUCT}</span>
            </a>
          )}
          <nav aria-label="Primary" className="app__nav">
            {nav.map((n) => (
              <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : undefined)}>
                <Icon name={n.icon} />
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="app__meta">
            <strong data-testid="workspace-name">{workspace.name}</strong>
            {demo ? (
              <span data-testid="demo-release">
                Release {demo.session.release.version} ({demo.session.release.sourceCommit ? demo.session.release.sourceCommit.slice(0, 7) : 'unknown commit'})
              </span>
            ) : (
              <>Version {me.service.version}</>
            )}
          </div>
        </aside>
        <div className="app__main">
          {demo ? (
            <DemoBar onTour={() => setTourOpen(true)} />
          ) : (
            <>
              {me.service.demo || (local && workspace.workspaceId === getConfig()?.exampleWorkspaceId) ? (
                <div className="app__banner" role="status" data-testid="demo-banner">
                  Made-up example — the organisation, people and figures shown are not real.
                </div>
              ) : null}
              {local ? <div className="app__local">Local server: nothing is kept when it stops, and the people are test people (not real sign-in).</div> : null}
              <header className="app__top">
                <div className="app__top-group">
                  {others.length && onSwitch ? (
                    <Field label="Organisation" htmlFor="workspace-switch">
                      <select
                        id="workspace-switch"
                        className="acp-select"
                        data-testid="workspace-switch"
                        value={workspace.workspaceId}
                        onChange={(e) => (e.target.value === '' ? onChoose() : onSwitch(e.target.value))}
                      >
                        {me.workspaces.map((w) => (
                          <option key={w.workspaceId} value={w.workspaceId}>
                            {w.name}
                          </option>
                        ))}
                        <option value="">All my organisations…</option>
                      </select>
                    </Field>
                  ) : null}
                  {me.invitations.length ? (
                    <Button size="small" onClick={onChoose} data-testid="invitations-waiting">
                      {me.invitations.length === 1 ? '1 invitation waiting' : `${me.invitations.length} invitations waiting`}
                    </Button>
                  ) : null}
                </div>
                <div className="app__top-group">
                  {local ? <IdentitySwitcher /> : null}
                  <span className="app__user">
                    <Avatar name={me.email ?? me.userId} size="small" />
                    <span className="acp-small" data-testid="current-user">
                      {me.email ?? me.userId} · {roleList(workspace.roles)}
                    </span>
                  </span>
                  {!others.length && !local ? (
                    <Button size="small" variant="ghost" onClick={onChoose} data-testid="my-organisations">
                      My organisations
                    </Button>
                  ) : null}
                  <Button size="small" onClick={() => signOut()}>
                    <Icon name="logout" size={15} />
                    Sign out
                  </Button>
                </div>
              </header>
              {refresh === 'signed_out' ? (
                <div className="app__stale" role="status" data-testid="refresh-status">
                  <span>Your sign-in has ended, so this page is no longer updating.</span>
                  <Button size="small" onClick={() => (getConfig()?.mode === 'cognito' ? void signIn() : window.location.reload())}>
                    Sign in again
                  </Button>
                </div>
              ) : refresh === 'failing' ? (
                <div className="app__stale" role="status" data-testid="refresh-status">
                  Some of this page could not be refreshed and may be out of date. Retrying.
                </div>
              ) : null}
            </>
          )}
          <main className="app__content" id="main" tabIndex={-1}>
            <Routes key={`${me.userId}/${workspace.workspaceId}`}>
              <Route path="/" element={<Navigate to="/overview" replace />} />
              <Route path="/overview" element={<OverviewPage />} />
              <Route path="/use-cases" element={<UseCasesPage />} />
              <Route path="/use-cases/new" element={<UseCaseFormPage />} />
              <Route path="/use-cases/import" element={<UseCaseImportPage />} />
              <Route path="/use-cases/:id" element={<UseCaseDetailPage />} />
              <Route path="/use-cases/:id/edit" element={<UseCaseFormPage />} />
              <Route path="/approvals" element={<ApprovalsPage />} />
              <Route path="/cost-and-value" element={<CostValuePage />} />
              <Route path="/rules" element={<RulesPage />} />
              <Route path="/audit" element={<AuditPage />} />
              <Route path="/people" element={<PeoplePage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<p>Page not found.</p>} />
            </Routes>
          </main>
        </div>
      </div>
      {demo ? <Tour open={tourOpen} onClose={() => setTourOpen(false)} /> : null}
    </SessionContext.Provider>
  );
}
