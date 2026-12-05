// SPDX-License-Identifier: Apache-2.0
// The public demo's controls. Only rendered when /config.json declares `mode: "demo"` (an explicitly
// enabled demo installation). Everything else in the console is the same product: no page is reimplemented
// here. The demo organisation and its figures are made up and fixed as of one date; only the visitor's own
// changes move anything, and the session is temporary.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { DEMO_BANNER, DEMO_ROLES, type DemoRole, type DemoSessionView } from '@acp/contracts';
import { Alert, Avatar, Button, Dialog, Icon, Spinner, dataRefresh } from '@acp/ui';
import { ApiError, credentialsMode, forgetInFlight } from './api';
import { authHeaders, getConfig, setDemoCsrf } from './auth';
import { websiteUrl } from './base';
import { THROTTLED_RETRYING, THROTTLED_STUCK, startFailure, type StartFailure, type StartStep } from './demoStart';
import { roleLabel } from './words';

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
        <Spinner label="Preparing your demo" />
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
              ? 'Your demo session has ended (sessions end after a while without use, or after two hours). Start a new one to carry on; what you changed has been discarded.'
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
            title="Choose whose eyes to look through. In your own workspace people sign in and an administrator gives them their roles."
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
                {roleLabel(r)}
              </option>
            ))}
          </select>
        </div>
        <div className="app__top-group">
          <span className="demo-asof" data-testid="demo-as-of" title="The demo organisation is made up. Its figures are fixed as of this date and do not move by themselves.">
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
      <div className="app__banner" role="status">
        <span data-testid="interactive-demo-banner">{session.banner}</span>{' '}
        <span data-testid="demo-temporary">Your visit is temporary: what you change is seen only by you and is discarded when the visit ends.</span>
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
        <p>This discards every change you made and starts again from the original example. The person you are viewing as is kept.</p>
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
  { title: 'One place for every use of AI', role: 'ceo', go: '/overview', goLabel: 'Look as the Chief executive', body: 'The Chief executive’s view answers one question: what AI do we use, who owns it, and is it paying its way? The organisation and every figure here are made up.' },
  { title: 'The register', role: 'cto', go: '/use-cases', goLabel: 'Look as the IT lead and open Use cases', body: 'Every use of AI has a card: its owner, what it is for, the information it handles, its risk, who approved it and last month’s figures. Switch between Cards and List; your choice is remembered. Almost everything is “declared”: recorded by its owner, not checked against the tool. The one exception here is linked to an agent in a simulated AWS account.' },
  { title: 'Approvals follow your rules', role: 'compliance', go: '/approvals', goLabel: 'Look as the Compliance lead and open Approvals', body: 'Who has to sign off is worked out from the risk and the information a use case handles. Nobody can sign off their own request. Rules are switched on and off on the Rules page.' },
  { title: 'Cost, and benefit Finance has checked', role: 'cfo', go: '/cost-and-value', goLabel: 'Look as the Finance lead and open Cost and value', body: 'Cost and usage are typed in month by month from invoices. Owners enter benefits; they count only once Finance has validated them.' },
  { title: 'Pausing is a record, not a switch', role: 'cto', go: '/use-cases?state=live', goLabel: 'Look as the IT lead and open the live use cases', body: 'Open a live use case and choose Pause. The decision and its reason are kept in the history, and you are told plainly that the tool itself still has to be switched off with its provider.' },
  { title: 'Unless it is an agent in your own AWS account', role: 'cto', go: '/aws-agents', goLabel: 'Look as the IT lead and open AWS agents', body: 'An installation can find the agents in its own AWS account, read how often they are used and switch a linked one off when its use case is paused. Here that account is simulated: two made-up agents, one of them not in the register. Nothing real is read or switched.' },
  { title: 'Start fresh whenever you like', body: 'Start fresh puts the original example back. Nothing you do here affects anyone else, and the session is temporary: it ends after a while without use.' },
];

/** Optional, skippable guided tour. It navigates and switches the person viewed as only when you click; it never changes data. */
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
