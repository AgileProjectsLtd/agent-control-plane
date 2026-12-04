// SPDX-License-Identifier: Apache-2.0
// Interactive demo controls. Only rendered when /config.json declares `mode: "demo"` (an
// explicitly enabled demo installation). Everything else in the console is the same product
// UI: pages, dashboards and Agent Cards are not reimplemented here. The demo company and its
// figures are fictional and fixed as of one date; only the visitor's own changes move anything.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { DEMO_BANNER, DEMO_ROLES, type DemoRole, type DemoSessionView } from '@acp/contracts';
import { Alert, Avatar, Button, Dialog, Icon, Spinner, dataRefresh } from '@acp/ui';
import { ApiError, credentialsMode, forgetInFlight } from './api';
import { authHeaders, getConfig, setDemoCsrf } from './auth';
import { websiteUrl } from './base';
import { THROTTLED_RETRYING, THROTTLED_STUCK, startFailure, type StartFailure, type StartStep } from './demoStart';

const ROLE_LABEL: Record<DemoRole, string> = { ceo: 'CEO', cfo: 'CFO', cto: 'CTO', compliance: 'Compliance' };

async function demoCall<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = getConfig()?.apiUrl ?? '';
  const headers: Record<string, string> = { accept: 'application/json', ...authHeaders(method) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: credentialsMode() });
  const text = await res.text();
  let parsed: { data?: T; error?: { code?: string; message?: string; requestId?: string } };
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(res.status, 'invalid_response', `unexpected response (${res.status})`);
  }
  if (!res.ok) throw new ApiError(res.status, parsed.error?.code ?? 'error', parsed.error?.message ?? `request failed (${res.status})`, parsed.error?.requestId);
  return parsed.data as T;
}

export interface DemoState {
  session: DemoSessionView;
  busy: boolean;
  setRole(role: DemoRole): Promise<void>;
  /** Discards the visitor's changes and starts again from the original company. */
  reset(): Promise<void>;
}

const DemoContext = createContext<DemoState | null>(null);
export const useDemo = () => useContext(DemoContext);

type Phase = { kind: 'loading' } | { kind: 'ready'; session: DemoSessionView } | { kind: 'expired' } | StartFailure;

/** Starts (or resumes) the anonymous demo session, then renders the console. */
export function DemoGate({ children, onSession }: { children: ReactNode; onSession: () => Promise<void> }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  // Keep the latest callback without re-running session bootstrap on every parent render.
  const onSessionRef = useRef(onSession);
  onSessionRef.current = onSession;

  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useCallback(async (fresh = false, attempt = 0) => {
    if (retry.current) clearTimeout(retry.current);
    retry.current = undefined;
    // An automatic retry keeps its message on screen instead of flashing back to "Preparing".
    if (attempt === 0) setPhase({ kind: 'loading' });
    let step: StartStep = 'session';
    try {
      const s = await demoCall<DemoSessionView>('POST', '/demo/v1/session', fresh ? { fresh: true } : {});
      setDemoCsrf(s.csrfToken);
      step = 'workspace';
      await onSessionRef.current();
      setPhase({ kind: 'ready', session: s });
    } catch (e) {
      const failure = startFailure(step, e, attempt);
      setPhase(failure);
      // The session exists by now (or the next try creates it), so a retry never asks for a fresh one.
      if (failure.kind === 'throttled' && failure.retryInMs !== undefined) retry.current = setTimeout(() => void start(false, attempt + 1), failure.retryInMs);
    }
  }, []);
  useEffect(
    () => () => {
      if (retry.current) clearTimeout(retry.current);
    },
    [],
  );

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // one session request per page load (also under StrictMode)
    started.current = true;
    void start(false);
  }, [start]);

  const handleError = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) setPhase({ kind: 'expired' });
    else if (e instanceof ApiError && e.status === 503) setPhase({ kind: 'unavailable', message: e.message });
  }, []);

  if (phase.kind === 'loading')
    return (
      <main className="signin" id="main">
        <h1 className="brand-title">
          <img src="logo-mark.svg" alt="" width={44} height={44} /> Agent Control Plane
        </h1>
        <p className="acp-muted">{DEMO_BANNER}</p>
        <Spinner label="Preparing your demo workspace" />
      </main>
    );
  if (phase.kind === 'throttled' && phase.retryInMs !== undefined)
    return (
      <main className="signin acp-card" id="main" data-testid="demo-retrying">
        <h1 className="brand-title">
          <img src="logo-mark.svg" alt="" width={44} height={44} /> Agent Control Plane
        </h1>
        <Alert tone="info" role="status">
          <p>{THROTTLED_RETRYING}</p>
        </Alert>
        <Spinner label="Waiting to retry" />
      </main>
    );
  if (phase.kind !== 'ready') {
    const text =
      phase.kind === 'capacity'
        ? phase.message
        : phase.kind === 'throttled'
          ? THROTTLED_STUCK
          : phase.kind === 'unavailable'
            ? `The interactive demo is temporarily unavailable. ${phase.message}`
            : phase.kind === 'expired'
              ? 'Your demo session has ended (sessions expire after inactivity or two hours). Start a new one to continue; the old workspace has been discarded.'
              : `The demo could not start: ${phase.message}`;
    return (
      <main className="signin acp-card" id="main">
        <h1 className="brand-title">
          <img src="logo-mark.svg" alt="" width={44} height={44} /> Agent Control Plane
        </h1>
        <Alert tone={phase.kind === 'error' ? 'danger' : 'warn'} role="alert">
          <p>{text}</p>
        </Alert>
        <div className="acp-row demo-tour__actions">
          <Button variant="primary" onClick={() => void start(phase.kind === 'expired')}>
            {phase.kind === 'expired' ? 'Start a new demo' : 'Try again'}
          </Button>
        </div>
      </main>
    );
  }

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      handleError(e);
      throw e;
    } finally {
      setBusy(false);
    }
  };

  const state: DemoState = {
    session: phase.session,
    busy,
    setRole: (role) =>
      act(async () => {
        const s = await demoCall<DemoSessionView>('PUT', '/demo/v1/session/role', { role });
        forgetInFlight(); // a read begun as the previous role must not answer the new one
        setPhase({ kind: 'ready', session: s });
        await onSessionRef.current();
      }),
    reset: () =>
      act(async () => {
        const s = await demoCall<DemoSessionView>('POST', '/demo/v1/session/reset', { confirm: true });
        setDemoCsrf(s.csrfToken);
        forgetInFlight();
        setPhase({ kind: 'ready', session: s });
        await onSessionRef.current();
        void dataRefresh.emit();
      }),
  };
  return <DemoContext.Provider value={state}>{children}</DemoContext.Provider>;
}

/** The fixed date the demo's figures are as of, as a date (never shifted into the reader's timezone). */
export function asOfText(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * The console's top bar in demo mode: one compact row with the demo marker, the role being viewed,
 * the date the figures are as of and the demo tools.
 */
export function DemoBar({ onTour }: { onTour: () => void }) {
  const demo = useDemo()!;
  const navigate = useNavigate();
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { session } = demo;
  const run = (p: Promise<void>) => {
    setError(null);
    return p.catch((e: unknown) => setError(e instanceof Error ? e.message : 'request failed'));
  };
  return (
    <>
      <header className="app__top" data-testid="demo-bar">
        <div className="app__top-group">
          <span className="demo-chip">
            <Icon name="flask" size={14} />
            Demo
          </span>
          <span className="demo-persona">
            <Avatar name={session.actor.displayName} size="small" />
            <span data-testid="current-user">
              {session.actor.displayName}
              <span className="acp-visually-hidden"> · {session.roleLabel}</span>
            </span>
          </span>
          <label htmlFor="demo-role" className="acp-visually-hidden">
            Viewing as
          </label>
          <select
            id="demo-role"
            className="acp-select"
            value={session.role}
            disabled={demo.busy}
            title="Switch role. In a real installation people sign in and an administrator assigns their roles."
            data-testid="demo-role"
            onChange={(e) =>
              run(
                demo.setRole(e.target.value as DemoRole).then(() => {
                  navigate('/overview');
                }),
              )
            }
          >
            {DEMO_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
        </div>
        <div className="app__top-group">
          <span className="demo-asof" data-testid="demo-as-of" title="The demo company is fictional. Its figures are fixed as of this date and do not move on their own.">
            <Icon name="clock" size={15} />
            Figures as of <strong>{asOfText(session.asOf)}</strong>
          </span>
          <Button size="small" variant="ghost" onClick={onTour} data-testid="tour-open">
            <Icon name="compass" size={15} />
            Tour
          </Button>
          <Button size="small" variant="ghost" onClick={() => setConfirmReset(true)} data-testid="demo-reset">
            <Icon name="reset" size={15} />
            Start fresh
          </Button>
        </div>
      </header>
      <div className="app__banner" role="status" data-testid="interactive-demo-banner">
        {session.banner}
      </div>
      {error ? (
        <div className="acp-alert acp-alert--danger demo-error" role="alert">
          <p>{error}</p>
        </div>
      ) : null}
      <Dialog
        open={confirmReset}
        title="Start fresh?"
        onClose={() => setConfirmReset(false)}
        actions={
          <>
            <Button onClick={() => setConfirmReset(false)}>Cancel</Button>
            <Button
              variant="danger"
              data-testid="demo-reset-confirm"
              onClick={() =>
                run(
                  demo.reset().then(() => {
                    setConfirmReset(false);
                    navigate('/overview');
                  }),
                )
              }
            >
              Start fresh
            </Button>
          </>
        }
      >
        <p>This discards every change you made and starts again from the original company. Your role is kept.</p>
      </Dialog>
    </>
  );
}

interface TourStep {
  title: string;
  body: string;
  role?: DemoRole;
  go?: string;
  goLabel?: string;
}

const TOUR: TourStep[] = [
  { title: 'One place for every AI tool (CEO)', role: 'ceo', go: '/overview', goLabel: 'View as CEO', body: 'The CEO view shows how many AI tools are registered, how many are in use and what benefit Finance has validated. The company and every figure here are fictional.' },
  { title: 'What an entry holds (CTO)', role: 'cto', go: '/agents', goLabel: 'View as CTO and open Agents', body: 'Each entry names its owners, its purpose, its risk and the models it uses. “Declared” means the details are as entered by the owner: the register is not connected to the tool.' },
  { title: 'Record a suspension (CTO)', role: 'cto', go: '/agents/sales-proposal-assistant', goLabel: 'View as CTO and open the Sales Proposal Assistant', body: 'Use “Suspend” on the agent page. The decision and its reason are recorded and audited, and you are told plainly that the tool itself still has to be switched off with its provider or owner.' },
  { title: 'Count only validated benefit (CFO)', role: 'cfo', go: '/finance', goLabel: 'View as CFO and open Finance', body: 'Owners claim benefits. A claim counts towards validated benefit and ROI only after Finance has reviewed it.' },
  { title: 'Start fresh whenever you like', body: 'Start fresh restores the original company. Nothing you do here affects anyone else: every visitor has a private workspace.' },
];

/** Optional, skippable guided tour. It navigates and switches the viewing role only when you click; it never changes data. */
export function Tour({ open, onClose }: { open: boolean; onClose: () => void }) {
  const demo = useDemo()!;
  const navigate = useNavigate();
  const [i, setI] = useState(0);
  if (!open) return null;
  const step = TOUR[i]!;
  const cfg = getConfig();
  const last = i === TOUR.length - 1;
  return (
    <div className="demo-tour acp-card" role="dialog" aria-modal="false" aria-labelledby="tour-title" data-testid="demo-tour">
      <p className="acp-eyebrow">
        Tour · {i + 1} of {TOUR.length}
      </p>
      <h2 id="tour-title">{step.title}</h2>
      <p>{step.body}</p>
      {step.go ? (
        <Button
          size="small"
          disabled={demo.busy}
          onClick={async () => {
            try {
              if (step.role && step.role !== demo.session.role) await demo.setRole(step.role);
              navigate(step.go!);
            } catch {
              // The demo gate shows what went wrong (an ended session, for example).
            }
          }}
        >
          {step.goLabel}
        </Button>
      ) : null}
      {last ? (
        <p className="acp-small">
          <a href={websiteUrl(cfg?.homeUrl)}>Project website</a> · <a href={cfg?.sourceUrl ?? 'https://github.com/AgileProjectsLtd/agent-control-plane'}>Source code</a>
        </p>
      ) : null}
      <div className="acp-row acp-row--between demo-tour__actions">
        <Button size="small" variant="ghost" onClick={onClose} data-testid="tour-skip">
          {last ? 'Close' : 'Skip tour'}
        </Button>
        <div className="acp-row">
          <Button size="small" disabled={i === 0} onClick={() => setI(i - 1)}>
            Back
          </Button>
          {!last ? (
            <Button size="small" variant="primary" onClick={() => setI(i + 1)} data-testid="tour-next">
              Next
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
