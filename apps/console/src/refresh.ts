// SPDX-License-Identifier: Apache-2.0
// Background refresh for the installed console. Each screen re-reads its data on a cadence matched to how
// soon someone has to act on it, only while its tab is visible, and once more when the tab is returned to.
// Refreshing never extends a sign-in: when the session has ended the refresh stops and says so.
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { dataRefresh } from '@acp/ui';
import { ApiError } from './api';

/** Seconds between refreshes of each screen; the first match wins. No match: refresh only on return to the tab. */
const CADENCE: ReadonlyArray<readonly [screen: RegExp, seconds: number | null]> = [
  [/^\/use-cases\/(new|[^/]+\/edit)\/?$/, null], // a form someone is filling in is never refreshed under them
  [/^\/use-cases\/[^/]/, 30], // one use case: a pause or a sign-off should be seen soon
  [/^\/use-cases\/?$/, 60],
  [/^\/approvals(\/|$)/, 30], // a request waiting for this person
  [/^\/audit(\/|$)/, 60],
  [/^\/(overview|cost-and-value)(\/|$)/, 60],
  // Rules, People and Settings change only when someone edits them.
];

export function refreshSeconds(pathname: string): number | null {
  return CADENCE.find(([screen]) => screen.test(pathname))?.[1] ?? null;
}

/** What one refresh found. `signed_out`: the session has ended, so further refreshes cannot succeed. */
export type RefreshOutcome = 'ok' | 'failed' | 'signed_out';
/** Whether the data on screen is being kept current. */
export type RefreshStatus = 'live' | 'failing' | 'signed_out';

/** The page lifecycle the refresh schedule depends on; replaced in tests. */
export interface PollClock {
  now(): number;
  visible(): boolean;
  /** Calls `fn` when the tab becomes visible, its window regains focus or the network returns. Returns a function that stops it. */
  onReturn(fn: () => void): () => void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

const browserClock: PollClock = {
  now: () => Date.now(),
  visible: () => document.visibilityState === 'visible',
  onReturn(fn) {
    const onVisible = () => {
      if (document.visibilityState === 'visible') fn();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', fn);
    window.addEventListener('online', fn);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', fn);
      window.removeEventListener('online', fn);
    };
  },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** A tab returned to this soon after its last refresh keeps what it has. */
const RETURN_MIN_MS = 5_000;
/** After a failure the wait doubles each time, up to this long. */
const RETRY_MAX_MS = 5 * 60_000;
/** What the doubling starts from on a screen that has no cadence of its own. */
const RETRY_BASE_MS = 15_000;
/** One failed refresh is a blip; the second in a row is reported. */
const REPORT_AFTER = 2;

/**
 * Runs `refresh` every `intervalMs` while the tab is visible (`null`: never on a timer), and at once when
 * the tab is returned to. The next wait starts when a refresh settles, so slow responses never stack up.
 * Failures back off; a `signed_out` outcome stops the schedule for good. Returns a function that stops it.
 */
export function startPolling(opts: { refresh: () => Promise<RefreshOutcome>; intervalMs: number | null; onStatus?: (status: RefreshStatus) => void; clock?: PollClock }): () => void {
  const clock = opts.clock ?? browserClock;
  // The screen has just loaded its own data, so the first refresh is a full interval away.
  let last = clock.now();
  let failures = 0;
  let timer: unknown;
  let running = false;
  let stopped = false;

  const wait = () => (failures === 0 ? opts.intervalMs : Math.min(RETRY_MAX_MS, (opts.intervalMs ?? RETRY_BASE_MS) * 2 ** Math.min(failures, 5)));
  const cancel = () => {
    if (timer !== undefined) clock.clearTimer(timer);
    timer = undefined;
  };
  const schedule = () => {
    cancel();
    const ms = wait();
    // Nothing is scheduled while the tab is hidden: `onReturn` picks the schedule up again.
    if (stopped || ms === null || !clock.visible()) return;
    timer = clock.setTimer(() => {
      timer = undefined;
      void run();
    }, ms);
  };
  const run = async () => {
    if (stopped || running || !clock.visible()) return;
    running = true;
    let outcome: RefreshOutcome;
    try {
      outcome = await opts.refresh();
    } catch {
      outcome = 'failed';
    }
    running = false;
    if (stopped) return;
    last = clock.now();
    if (outcome === 'signed_out') {
      stop();
      opts.onStatus?.('signed_out');
      return;
    }
    failures = outcome === 'ok' ? 0 : failures + 1;
    if (failures === 0) opts.onStatus?.('live');
    else if (failures >= REPORT_AFTER) opts.onStatus?.('failing');
    schedule();
  };
  const unsubscribe = clock.onReturn(() => {
    if (stopped || running || !clock.visible()) return;
    if (clock.now() - last >= RETURN_MIN_MS) {
      cancel();
      void run();
    } else if (timer === undefined) schedule();
  });
  function stop() {
    stopped = true;
    cancel();
    unsubscribe();
  }
  schedule();
  return stop;
}

/** Re-reads everything on screen. An expired or missing sign-in is told apart from an ordinary failure. */
export async function refreshScreen(): Promise<RefreshOutcome> {
  const errors = await dataRefresh.emit();
  if (errors.some((e) => e instanceof ApiError && e.status === 401)) return 'signed_out';
  return errors.length > 0 ? 'failed' : 'ok';
}

/**
 * Keeps the current screen's data fresh while `enabled`, and reports whether it is. The interactive demo
 * passes `false`: its figures are fixed, and only the visitor's own actions change anything.
 */
export function useBackgroundRefresh(enabled: boolean): RefreshStatus {
  const { pathname } = useLocation();
  const [status, setStatus] = useState<RefreshStatus>('live');
  const seconds = refreshSeconds(pathname);
  const signedOut = status === 'signed_out';
  useEffect(() => {
    // Once the session has ended nothing can be refreshed until the user signs in again.
    if (!enabled || signedOut) return;
    setStatus('live');
    return startPolling({ refresh: refreshScreen, intervalMs: seconds === null ? null : seconds * 1000, onStatus: setStatus });
  }, [enabled, signedOut, pathname, seconds]);
  return status;
}
