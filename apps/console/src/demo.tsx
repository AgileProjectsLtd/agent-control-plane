// SPDX-License-Identifier: Apache-2.0
// Interactive demo controls. Only rendered when /config.json declares `mode: "demo"` (an
// explicitly enabled demo installation). Everything else in the console is the same product
// UI: pages, dashboards, Agent Cards and policy editor are not reimplemented here.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { DEMO_BANNER, DEMO_ROLES, DEMO_SPEEDS, type DemoEvent, type DemoRole, type DemoSessionView, type SimulationStateView } from '@acp/contracts';
import { Alert, Avatar, Button, Dialog, Icon, Spinner, dataRefresh } from '@acp/ui';
import { ApiError, credentialsMode, forgetInFlight } from './api';
import { authHeaders, getConfig, setDemoCsrf } from './auth';
import { THROTTLED_RETRYING, THROTTLED_STUCK, startFailure, type StartFailure, type StartStep } from './demoStart';

const TICK_MS = 8_000;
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
  sim: SimulationStateView | null;
  events: DemoEvent[];
  busy: boolean;
  setRole(role: DemoRole): Promise<void>;
  control(action: 'play' | 'pause' | 'speed', speed?: number): Promise<void>;
  step(): Promise<void>;
  reset(): Promise<void>;
  refreshEvents(): Promise<void>;
}

const DemoContext = createContext<DemoState | null>(null);
export const useDemo = () => useContext(DemoContext);

type Phase = { kind: 'loading' } | { kind: 'ready'; session: DemoSessionView } | { kind: 'expired' } | StartFailure;

/** Starts (or resumes) the anonymous demo session, then renders the console. */
export function DemoGate({ children, onSession }: { children: ReactNode; onSession: () => Promise<void> }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [sim, setSim] = useState<SimulationStateView | null>(null);
  const [events, setEvents] = useState<DemoEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const backoff = useRef(0);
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
      setSim(await demoCall<SimulationStateView | null>('GET', '/demo/v1/simulation'));
      setEvents(await demoCall<DemoEvent[]>('GET', '/demo/v1/events?limit=50'));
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

  const refreshEvents = useCallback(async () => {
    try {
      setEvents(await demoCall<DemoEvent[]>('GET', '/demo/v1/events?limit=50'));
    } catch (e) {
      handleError(e);
    }
  }, [handleError]);

  const playing = sim?.playing ?? false;
  const ready = phase.kind === 'ready';

  // Tick loop: only while the page is visible and the simulation is playing.
  useEffect(() => {
    if (!ready || !playing) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = (ms: number) => {
      timer = setTimeout(run, ms);
    };
    const run = async () => {
      if (stopped) return;
      if (document.visibilityState !== 'visible') return schedule(TICK_MS);
      try {
        const r = await demoCall<{ state: SimulationStateView; newEvents: number; busy: boolean; events: DemoEvent[] }>('POST', '/demo/v1/simulation/tick');
        setSim(r.state);
        setEvents(r.events);
        if (r.newEvents > 0) void dataRefresh.emit();
        backoff.current = r.busy ? Math.min(backoff.current + 1, 4) : 0;
      } catch (e) {
        if (e instanceof ApiError && e.status === 429) backoff.current = Math.min(backoff.current + 1, 4);
        else handleError(e);
      }
      if (!stopped) schedule(TICK_MS * (1 + backoff.current));
    };
    schedule(TICK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && timer === undefined) schedule(TICK_MS);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready, playing, handleError]);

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
    sim,
    events,
    busy,
    refreshEvents,
    setRole: (role) =>
      act(async () => {
        const s = await demoCall<DemoSessionView>('PUT', '/demo/v1/session/role', { role });
        forgetInFlight(); // a read begun as the previous role must not answer the new one
        setPhase({ kind: 'ready', session: s });
        await onSessionRef.current();
        await refreshEvents();
      }),
    control: (action, speed) =>
      act(async () => {
        setSim(await demoCall<SimulationStateView>('POST', '/demo/v1/simulation/control', { action, ...(speed ? { speed } : {}) }));
      }),
    step: () =>
      act(async () => {
        const r = await demoCall<{ state: SimulationStateView; newEvents: number; events: DemoEvent[] }>('POST', '/demo/v1/simulation/step');
        setSim(r.state);
        setEvents(r.events);
        void dataRefresh.emit();
      }),
    reset: () =>
      act(async () => {
        const s = await demoCall<DemoSessionView>('POST', '/demo/v1/session/reset', { confirm: true });
        forgetInFlight();
        setPhase({ kind: 'ready', session: s });
        setSim(await demoCall<SimulationStateView>('GET', '/demo/v1/simulation'));
        await onSessionRef.current();
        await refreshEvents();
        void dataRefresh.emit();
      }),
  };
  return <DemoContext.Provider value={state}>{children}</DemoContext.Provider>;
}

function simTime(iso?: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

/**
 * The console's top bar in demo mode: one compact row with the demo marker, the role being viewed,
 * the simulation controls and the demo tools.
 */
export function DemoBar({ onTour, onFeed, feedOpen }: { onTour: () => void; onFeed: () => void; feedOpen: boolean }) {
  const demo = useDemo()!;
  const navigate = useNavigate();
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { session, sim } = demo;
  const run = (p: Promise<void>) => p.catch((e: unknown) => setError(e instanceof Error ? e.message : 'request failed'));
  return (
    <>
      <header className="app__top" data-testid="demo-bar">
        <div className="app__top-group">
          <span className="demo-chip" role="status" title={session.banner} data-testid="interactive-demo-banner">
            <Icon name="flask" size={14} />
            Demo
            <span className="acp-visually-hidden">: {session.banner}</span>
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
          <div className="demo-sim" role="group" aria-label="Simulation controls">
            {sim?.playing ? (
              <Button size="small" variant="primary" className="acp-btn--icon" onClick={() => run(demo.control('pause'))} disabled={demo.busy} aria-label="Pause" title="Pause" data-testid="sim-pause">
                <Icon name="pause" size={15} />
              </Button>
            ) : (
              <Button size="small" variant="primary" className="acp-btn--icon" onClick={() => run(demo.control('play'))} disabled={demo.busy || (sim?.eventsRemaining ?? 1) === 0} aria-label="Play" title="Play" data-testid="sim-play">
                <Icon name="play" size={15} />
              </Button>
            )}
            <Button size="small" variant="ghost" className="acp-btn--icon" onClick={() => run(demo.step())} disabled={demo.busy || sim?.playing} aria-label="Step forward five minutes" title="Step forward five minutes (pause first)" data-testid="sim-step">
              <Icon name="step" size={15} />
            </Button>
            <label htmlFor="demo-speed" className="acp-visually-hidden">
              Speed
            </label>
            <select id="demo-speed" className="acp-select" value={sim?.speed ?? 5} disabled={demo.busy} onChange={(e) => run(demo.control('speed', Number(e.target.value)))} data-testid="sim-speed">
              {DEMO_SPEEDS.map((v) => (
                <option key={v} value={v}>
                  {v}×
                </option>
              ))}
            </select>
            <span className="demo-clock" data-testid="sim-clock" aria-live="off" title="Simulated time">
              <Icon name="clock" size={15} />
              <strong>{simTime(sim?.virtualNow)}</strong>
            </span>
          </div>
          <Button size="small" variant="ghost" onClick={onFeed} aria-expanded={feedOpen} aria-controls="demo-feed" data-testid="feed-toggle">
            <Icon name="activity" size={15} />
            Activity
          </Button>
          <Button size="small" variant="ghost" onClick={onTour} data-testid="tour-open">
            <Icon name="compass" size={15} />
            Tour
          </Button>
          <Button size="small" variant="ghost" onClick={() => setConfirmReset(true)} data-testid="demo-reset">
            <Icon name="reset" size={15} />
            Reset
          </Button>
        </div>
      </header>
      {error ? (
        <div className="acp-alert acp-alert--danger demo-error" role="alert">
          <p>{error}</p>
        </div>
      ) : null}
      <Dialog
        open={confirmReset}
        title="Reset the demo?"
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
              Reset
            </Button>
          </>
        }
      >
        <p>This discards every change you made and starts again from the original company. Your role is kept.</p>
      </Dialog>
    </>
  );
}

/** Live event feed drawer (newest first). */
export function EventFeed({ open, onClose }: { open: boolean; onClose: () => void }) {
  const demo = useDemo()!;
  if (!open) return null;
  return (
    <aside id="demo-feed" className="demo-feed acp-card" aria-label="Simulated agent activity" data-testid="demo-feed">
      <div className="acp-row acp-row--between">
        <h2>Activity</h2>
        <Button size="small" variant="ghost" className="acp-btn--icon" onClick={onClose} aria-label="Close activity">
          <Icon name="x" size={16} />
        </Button>
      </div>
      <ol className="demo-feed__list" aria-live="polite" aria-relevant="additions">
        {demo.events.length === 0 ? <li className="acp-muted">No activity yet. Press play.</li> : null}
        {demo.events.map((e) => (
          <li key={e.eventId} className={`demo-feed__item demo-feed__item--${e.kind.split('.')[0]}`} data-testid="demo-event">
            <span className="acp-small acp-muted">{simTime(e.virtualAt)}</span>
            <strong>{e.agentName}</strong>
            <span>{e.summary}</span>
            {e.reason ? <span className="acp-small acp-muted">reason: {e.reason.replace(/_/g, ' ')}</span> : null}
          </li>
        ))}
      </ol>
    </aside>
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
  { title: 'Suspend an agent (CTO)', role: 'cto', go: '/agents/sales-proposal-assistant', goLabel: 'View as CTO and open the Sales Proposal Assistant', body: 'Use “Suspend” on the agent page. From the next simulated request, new runs and model or tool calls are refused. Work already dispatched may still finish — ACP never claims to stop external processes.' },
  { title: 'See the business effect (CEO)', role: 'ceo', go: '/overview', goLabel: 'View as CEO', body: 'Let the simulation run, then compare runs and value on the CEO dashboard. Throughput and value from the suspended agent stop accruing; history is kept.' },
  { title: 'Approve an exact email (Compliance)', role: 'compliance', go: '/approvals', goLabel: 'View as Compliance and open Approvals', body: 'Pending outbound emails wait for a decision on the exact content. Approving dispatches it once (simulated); rejecting or editing policy means nothing is sent.' },
  { title: 'Tighten a budget (CFO)', role: 'cfo', go: '/policies', goLabel: 'View as CFO and open Policies & budgets', body: 'Edit budgets.md, validate and activate it. Later model calls that would exceed the remaining allowance are refused by an atomic reservation; you will see “budget” denials in Activity.' },
  { title: 'Reset whenever you like', body: 'Reset restores the original company. Nothing you do here affects anyone else: every visitor has a private workspace.' },
];

/** Optional, skippable guided tour. It navigates and switches the viewing role only when you click; it never changes settings. */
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
          onClick={async () => {
            if (step.role && step.role !== demo.session.role) await demo.setRole(step.role);
            navigate(step.go!);
          }}
        >
          {step.goLabel}
        </Button>
      ) : null}
      {last ? (
        <p className="acp-small">
          Ready for your own AWS account? <a href={cfg?.installUrl ?? 'https://agentcontrolplane.app/install'}>Installation guide</a> ·{' '}
          <a href={cfg?.sourceUrl ?? 'https://github.com/AgileProjectsLtd/agent-control-plane'}>Source code</a>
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

