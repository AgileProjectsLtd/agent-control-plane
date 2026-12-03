// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import type { ApprovalRecord, MeResponse, Permission } from '@acp/contracts';
import { Alert, Avatar, Button, ErrorState, Field, Icon, Spinner, useAsync, type IconName } from '@acp/ui';
import { api } from './api';
import { websiteUrl, withBase } from './base';
import { completeSignIn, getConfig, getDevUser, listDemoUsers, loadRuntimeConfig, setDevUser, signIn, signOut, type DemoUser } from './auth';
import { makeSession, SessionContext, type Session } from './session';
import { DemoBar, DemoGate, EventFeed, Tour, useDemo } from './demo';
import { useBackgroundRefresh } from './refresh';
import { OverviewPage } from './pages/Overview';
import { AgentsPage } from './pages/Agents';
import { AgentDetailPage } from './pages/AgentDetail';
import { RunDetailPage } from './pages/RunDetail';
import { ReleasesPage } from './pages/Releases';
import { ApprovalsPage } from './pages/Approvals';
import { ModelsToolsPage } from './pages/ModelsTools';
import { PoliciesPage } from './pages/Policies';
import { FinancePage } from './pages/Finance';
import { AuditPage } from './pages/Audit';
import { SettingsPage } from './pages/Settings';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  allowed: (s: Session) => boolean;
}

const DASHBOARD_PERMS: Permission[] = ['dashboards.ceo', 'dashboards.cfo', 'dashboards.cto', 'dashboards.compliance'];

/**
 * How many approvals are waiting, beside the navigation entry, so that nobody has to open the screen
 * to find out. It is the same list the Approvals screen shows this person, and it refreshes with the
 * screen in view. Nothing is shown when none is waiting or the count cannot be read.
 */
function PendingApprovals() {
  const { data } = useAsync(() => api.data<ApprovalRecord[]>('/api/v1/approvals?state=pending&limit=200'), []);
  const n = data?.length ?? 0;
  if (n === 0) return null;
  return (
    <span className="app__nav-count" data-testid="pending-approvals">
      <span aria-hidden="true">{n >= 200 ? '199+' : n}</span>
      <span className="acp-visually-hidden"> ({n >= 200 ? 'more than 199' : n} waiting)</span>
    </span>
  );
}

export const NAV: NavItem[] = [
  { to: '/overview', label: 'Overview', icon: 'grid', allowed: () => true },
  { to: '/agents', label: 'Agents', icon: 'bot', allowed: (s) => s.can('agents.read') },
  { to: '/releases', label: 'Sandbox & Releases', icon: 'flask', allowed: (s) => s.canAny('releases.submit', 'releases.approve', 'releases.activate') },
  { to: '/approvals', label: 'Approvals', icon: 'approve', allowed: (s) => s.canAny('approvals.read', 'approvals.decide') },
  { to: '/models', label: 'Models & Tools', icon: 'cpu', allowed: (s) => s.can('config.read') },
  { to: '/policies', label: 'Policies', icon: 'shield', allowed: (s) => s.can('config.read') },
  { to: '/finance', label: 'Finance', icon: 'wallet', allowed: (s) => s.can('benefits.validate') },
  { to: '/audit', label: 'Audit', icon: 'list', allowed: (s) => s.can('audit.read') },
  { to: '/settings', label: 'Settings', icon: 'sliders', allowed: (s) => s.canAny('users.admin', 'setup.admin', 'health.read') },
];

function LocalIdentityPicker({ onPick }: { onPick: (u: string) => void }) {
  const [users, setUsers] = useState<DemoUser[]>([]);
  useEffect(() => {
    listDemoUsers().then(setUsers, () => setUsers([]));
  }, []);
  return (
    <main className="signin acp-card" id="main">
      <h1 className="brand-title"><img src="logo-mark.svg" alt="" width={44} height={44} /> Agent Control Plane</h1>
      <Alert tone="warn">
        <p>
          <strong>Local demo identity — not authentication.</strong> This console is connected to the local demo server ({getConfig()?.localLabel}). Choose a demo identity to explore role-based views.
        </p>
      </Alert>
      <div className="acp-stack signin__list">
        {users.map((u) => (
          <div key={u.userId} className="acp-row acp-row--between">
            <span>
              <strong>{u.label}</strong> <span className="acp-muted acp-small">({u.groups.join(', ')})</span>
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
    <Field label="Local demo identity — not authentication" htmlFor="dev-identity">
      <select
        id="dev-identity"
        className="acp-select"
        value={getDevUser() ?? ''}
        onChange={(e) => {
          setDevUser(e.target.value);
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

export function App() {
  const [phase, setPhase] = useState<'loading' | 'signin' | 'pick' | 'ready' | 'error' | 'demo'>('loading');
  const [error, setError] = useState<unknown>();
  const [me, setMe] = useState<MeResponse>();

  const loadMe = useCallback(async () => {
    try {
      const r = await api.get<MeResponse>('/api/v1/me');
      setMe(r.data);
      setPhase('ready');
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401) setPhase(getConfig()?.mode === 'local' ? 'pick' : 'signin');
      else {
        setError(e);
        setPhase('error');
      }
    }
  }, []);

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

  if (phase === 'demo')
    return (
      <DemoGate
        onSession={async () => {
          const r = await api.get<MeResponse>('/api/v1/me');
          setMe(r.data);
        }}
      >
        {me ? <Shell me={me} reload={loadMe} /> : <Spinner label="Loading" />}
      </DemoGate>
    );
  if (phase === 'loading')
    return (
      <main className="signin" id="main">
        <Spinner label="Loading Agent Control Plane" />
      </main>
    );
  if (phase === 'error')
    return (
      <main className="signin" id="main">
        <h1 className="brand-title"><img src="logo-mark.svg" alt="" width={44} height={44} /> Agent Control Plane</h1>
        <ErrorState error={error} onRetry={() => window.location.reload()} />
      </main>
    );
  if (phase === 'pick')
    return (
      <LocalIdentityPicker
        onPick={(u) => {
          setDevUser(u);
          setPhase('loading');
          loadMe();
        }}
      />
    );
  if (phase === 'signin' || !me)
    return (
      <main className="signin acp-card" id="main">
        <h1 className="brand-title"><img src="logo-mark.svg" alt="" width={44} height={44} /> Agent Control Plane</h1>
        <p className="acp-muted">Sign in with your organisation account. Accounts are created by an administrator; there is no self-registration.</p>
        <Button variant="primary" onClick={() => signIn()}>
          Sign in
        </Button>
      </main>
    );

  return <Shell me={me} reload={loadMe} />;
}

function Shell({ me, reload }: { me: MeResponse; reload: () => void }) {
  const demo = useDemo();
  // The interactive demo refreshes on its simulation clock; everywhere else each screen keeps itself current.
  const refresh = useBackgroundRefresh(!demo);
  const [feedOpen, setFeedOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const session = makeSession(me, reload, getConfig()?.mode === 'local');
  const nav = NAV.filter((n) => n.allowed(session));
  const inst = me.installation;
  const firstDashboard = DASHBOARD_PERMS.some((p) => session.can(p));

  return (
    <SessionContext.Provider value={session}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <div className="app">
        <aside className="app__side">
          {demo ? (
            // In the demo the logo leads back to the website the visitor came from; Overview is one tap away in the navigation.
            <a className="app__brand" href={websiteUrl(getConfig()?.homeUrl)} title="Back to the Agent Control Plane website" aria-label="Agent Control Plane website" data-testid="brand-website">
              <img src="logo-mark-dark.svg" alt="" /> <span>Agent Control Plane</span>
            </a>
          ) : (
            <a className="app__brand" href={withBase('/overview')}>
              <img src="logo-mark-dark.svg" alt="" /> <span>Agent Control Plane</span>
            </a>
          )}
          <nav aria-label="Primary" className="app__nav">
            {nav.map((n) => (
              <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : undefined)}>
                <Icon name={n.icon} />
                {n.label}
                {n.to === '/approvals' ? <PendingApprovals /> : null}
              </NavLink>
            ))}
          </nav>
          <div className="app__meta">
            <strong>{inst.installationName}</strong>
            {inst.region} · {inst.stageLabel}
            <br />
            {demo ? (
              <span data-testid="demo-release">
                Release {demo.session.release.version} ({demo.session.release.sourceCommit ? demo.session.release.sourceCommit.slice(0, 7) : 'unknown commit'})
              </span>
            ) : (
              <>
                v{inst.version} · config rev {inst.configRevision}
              </>
            )}
          </div>
        </aside>
        <div className="app__main">
          {demo ? (
            <DemoBar onTour={() => setTourOpen(true)} onFeed={() => setFeedOpen((o) => !o)} feedOpen={feedOpen} />
          ) : (
            <>
              {inst.demoMode ? (
                <div className="app__banner" role="status" data-testid="demo-banner">
                  Demo mode — records shown include clearly labelled synthetic demo data. Not live customer metrics.
                </div>
              ) : null}
              {session.local ? <div className="app__local">Local demo server: in-memory store, simulated AWS adapters, header-based identity (not authentication).</div> : null}
              <header className="app__top">
                <div className="app__status">
                  <Icon name="cpu" size={16} />
                  <span>
                    Inference: <strong>{inst.inferenceMode}</strong>
                    {inst.degraded.length ? ` · ${inst.degraded.length} degraded feature${inst.degraded.length > 1 ? 's' : ''}` : ''}
                  </span>
                </div>
                <div className="app__top-group">
                  {session.local ? <IdentitySwitcher /> : null}
                  <span className="app__user">
                    <Avatar name={me.email ?? me.userId} size="small" />
                    <span className="acp-small" data-testid="current-user">
                      {me.email ?? me.userId} · {me.roles.join(', ') || 'no roles'}
                    </span>
                  </span>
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
            <Routes key={me.userId}>
              <Route path="/" element={<Navigate to="/overview" replace />} />
              <Route path="/overview" element={<OverviewPage hasDashboards={firstDashboard} />} />
              <Route path="/agents" element={<AgentsPage />} />
              <Route path="/agents/:id" element={<AgentDetailPage />} />
              <Route path="/runs/:id" element={<RunDetailPage />} />
              <Route path="/releases" element={<ReleasesPage />} />
              <Route path="/approvals" element={<ApprovalsPage />} />
              <Route path="/approvals/:id" element={<ApprovalsPage />} />
              <Route path="/models" element={<ModelsToolsPage />} />
              <Route path="/policies" element={<PoliciesPage />} />
              <Route path="/finance" element={<FinancePage />} />
              <Route path="/audit" element={<AuditPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<p>Page not found.</p>} />
            </Routes>
          </main>
        </div>
      </div>
      {demo ? <EventFeed open={feedOpen} onClose={() => setFeedOpen(false)} /> : null}
      {demo ? <Tour open={tourOpen} onClose={() => setTourOpen(false)} /> : null}
    </SessionContext.Provider>
  );
}
