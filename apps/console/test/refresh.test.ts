// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import { dataRefresh, isEditing } from '@acp/ui';
import { ApiError } from '../src/api';
import { mergeNewest } from '../src/pages/Audit';
import { refreshScreen, refreshSeconds, startPolling, type PollClock, type RefreshOutcome, type RefreshStatus } from '../src/refresh';

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

/** A page lifecycle under the test's control: time moves only when the test moves it. */
function fakePage() {
  let now = 0;
  let visible = true;
  let ids = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const returns = new Set<() => void>();
  const clock: PollClock = {
    now: () => now,
    visible: () => visible,
    onReturn(fn) {
      returns.add(fn);
      return () => returns.delete(fn);
    },
    setTimer(fn, ms) {
      timers.set(++ids, { at: now + ms, fn });
      return ids;
    },
    clearTimer: (id) => void timers.delete(id as number),
  };
  return {
    clock,
    timers: () => timers.size,
    listeners: () => returns.size,
    /** Moves time forward, firing each due timer in order and letting its refresh finish. */
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await settle();
      }
      now = end;
    },
    hide() {
      visible = false;
    },
    async comeBack() {
      visible = true;
      returns.forEach((fn) => fn());
      await settle();
    },
  };
}

/** A refresh whose outcomes the test scripts; it records when each one ran. */
function scripted(page: ReturnType<typeof fakePage>, outcomes: RefreshOutcome[] = []) {
  const at: number[] = [];
  const statuses: RefreshStatus[] = [];
  const refresh = async () => {
    at.push(page.clock.now() / 1000);
    return outcomes.shift() ?? 'ok';
  };
  return { at, statuses, refresh, onStatus: (s: RefreshStatus) => void statuses.push(s) };
}

describe('refresh cadence per screen', () => {
  it('matches how soon someone has to act on each screen', () => {
    expect(refreshSeconds('/use-cases/invoice-processing')).toBe(30);
    expect(refreshSeconds('/approvals')).toBe(30);
    expect(refreshSeconds('/use-cases')).toBe(60);
    expect(refreshSeconds('/use-cases/')).toBe(60);
    expect(refreshSeconds('/audit')).toBe(60);
    expect(refreshSeconds('/overview')).toBe(60);
    expect(refreshSeconds('/cost-and-value')).toBe(60);
  });

  it('never refreshes a form someone is filling in', () => {
    expect(refreshSeconds('/use-cases/new')).toBeNull();
    expect(refreshSeconds('/use-cases/invoice-processing/edit')).toBeNull();
    // A use case that happens to be called "new-starter-guide" is still a use case page.
    expect(refreshSeconds('/use-cases/new-starter-guide')).toBe(30);
  });

  it('leaves rules, people, settings and unknown screens to refresh only when the tab is returned to', () => {
    for (const path of ['/rules', '/people', '/settings', '/', '/use-casesx', '/auditors', '/nowhere']) expect(refreshSeconds(path)).toBeNull();
  });
});

describe('refresh schedule', () => {
  it('refreshes every interval while the tab is visible, starting a full interval after the screen loaded', async () => {
    const page = fakePage();
    const s = scripted(page);
    const stop = startPolling({ ...s, intervalMs: 15_000, clock: page.clock });
    await page.advance(14_999);
    expect(s.at).toEqual([]);
    await page.advance(46_000);
    expect(s.at).toEqual([15, 30, 45, 60]);
    stop();
    await page.advance(120_000);
    expect(s.at).toHaveLength(4);
    expect(page.timers()).toBe(0);
    expect(page.listeners()).toBe(0);
  });

  it('waits for a slow refresh to finish before counting the next interval', async () => {
    const page = fakePage();
    let finish: (o: RefreshOutcome) => void = () => undefined;
    let calls = 0;
    startPolling({ refresh: () => new Promise<RefreshOutcome>((r) => ((calls += 1), (finish = r))), intervalMs: 15_000, clock: page.clock });
    await page.advance(15_000);
    expect(calls).toBe(1);
    // The response takes 40 seconds: no second request is sent on top of it, even on return to the tab.
    await page.advance(40_000);
    await page.comeBack();
    expect(calls).toBe(1);
    expect(page.timers()).toBe(0);
    finish('ok');
    await settle();
    await page.advance(14_999);
    expect(calls).toBe(1);
    await page.advance(1);
    expect(calls).toBe(2);
  });

  it('does nothing while the tab is hidden and refreshes at once when it is returned to', async () => {
    const page = fakePage();
    const s = scripted(page);
    startPolling({ ...s, intervalMs: 60_000, clock: page.clock });
    await page.advance(60_000);
    expect(s.at).toEqual([60]);
    page.hide();
    await page.advance(600_000);
    expect(s.at).toEqual([60]);
    expect(page.timers()).toBe(0);
    await page.comeBack();
    expect(s.at).toEqual([60, 660]);
    await page.advance(60_000);
    expect(s.at).toEqual([60, 660, 720]);
  });

  it('keeps what it has when the tab is returned to within five seconds of a refresh', async () => {
    const page = fakePage();
    const s = scripted(page);
    startPolling({ ...s, intervalMs: 15_000, clock: page.clock });
    await page.advance(15_000);
    await page.advance(3_000);
    await page.comeBack(); // a focus event on a tab that never went away
    page.hide();
    await page.advance(1_000);
    await page.comeBack();
    expect(s.at).toEqual([15]);
    // The wait already under way is left alone.
    await page.advance(11_000);
    expect(s.at).toEqual([15, 30]);
  });

  it('picks the schedule up again when a refresh finished after the tab was hidden', async () => {
    const page = fakePage();
    let finish: (o: RefreshOutcome) => void = () => undefined;
    const at: number[] = [];
    startPolling({ refresh: () => new Promise<RefreshOutcome>((r) => (at.push(page.clock.now() / 1000), (finish = r))), intervalMs: 15_000, clock: page.clock });
    await page.advance(15_000);
    page.hide();
    finish('ok');
    await settle();
    expect(page.timers()).toBe(0); // nothing is scheduled for a hidden tab
    await page.advance(2_000);
    await page.comeBack(); // too soon to refresh again, but the next one is now due 15 seconds on
    expect(at).toEqual([15]);
    await page.advance(15_000);
    expect(at).toEqual([15, 32]);
  });

  it('refreshes a screen with no cadence only on return to the tab', async () => {
    const page = fakePage();
    const s = scripted(page);
    startPolling({ ...s, intervalMs: null, clock: page.clock });
    await page.advance(3_600_000);
    expect(s.at).toEqual([]);
    expect(page.timers()).toBe(0);
    await page.comeBack();
    expect(s.at).toEqual([3600]);
    await page.advance(3_600_000);
    expect(s.at).toEqual([3600]);
  });

  it('backs off while refreshes fail, reports the second failure in a row, and recovers', async () => {
    const page = fakePage();
    const s = scripted(page, ['failed', 'failed', 'failed', 'failed', 'failed', 'failed', 'ok']);
    startPolling({ ...s, intervalMs: 15_000, clock: page.clock });
    await page.advance(15_000);
    expect(s.statuses).toEqual([]); // one failure is a blip
    await page.advance(30_000);
    expect(s.statuses).toEqual(['failing']);
    await page.advance(3_600_000);
    // Waits of 15s, then 30, 60, 120, 240, capped at 300, 300; back to 15 once a refresh succeeds.
    expect(s.at.slice(0, 9)).toEqual([15, 45, 105, 225, 465, 765, 1065, 1080, 1095]);
    expect(s.statuses.at(-1)).toBe('live');
    expect(s.statuses.filter((x) => x === 'failing')).toHaveLength(5);
  });

  it('retries a failed refresh at once when the tab is returned to, and on a screen with no cadence', async () => {
    const page = fakePage();
    const s = scripted(page, ['failed', 'failed', 'ok']);
    startPolling({ ...s, intervalMs: null, clock: page.clock });
    await page.advance(100_000);
    await page.comeBack();
    expect(s.at).toEqual([100]);
    // No cadence of its own, but a failure is retried: after 30 seconds, then 60.
    await page.advance(30_000);
    expect(s.at).toEqual([100, 130]);
    expect(s.statuses).toEqual(['failing']);
    await page.advance(20_000);
    await page.comeBack();
    expect(s.at).toEqual([100, 130, 150]);
    expect(s.statuses).toEqual(['failing', 'live']);
    await page.advance(3_600_000);
    expect(s.at).toHaveLength(3);
  });

  it('treats a refresh that throws as a failure', async () => {
    const page = fakePage();
    let calls = 0;
    const statuses: RefreshStatus[] = [];
    startPolling({ refresh: () => ((calls += 1), Promise.reject(new Error('offline'))), intervalMs: 15_000, onStatus: (x) => void statuses.push(x), clock: page.clock });
    await page.advance(45_000);
    expect(calls).toBe(2);
    expect(statuses).toEqual(['failing']);
  });

  it('stops for good when the session has ended: polling never keeps a sign-in alive', async () => {
    const page = fakePage();
    const s = scripted(page, ['ok', 'signed_out']);
    startPolling({ ...s, intervalMs: 15_000, clock: page.clock });
    await page.advance(30_000);
    expect(s.statuses).toEqual(['live', 'signed_out']);
    expect(page.timers()).toBe(0);
    expect(page.listeners()).toBe(0);
    await page.advance(3_600_000);
    await page.comeBack();
    expect(s.at).toEqual([15, 30]);
  });
});

describe('refreshing a screen', () => {
  const subscriptions: Array<() => void> = [];
  const listen = (l: () => unknown) => subscriptions.push(dataRefresh.subscribe(l));
  afterEach(() => subscriptions.splice(0).forEach((off) => off()));

  it('asks every data hook to refetch and is fine when all of them succeed', async () => {
    let asked = 0;
    listen(() => void (asked += 1));
    listen(async () => void (asked += 1));
    expect(await refreshScreen()).toBe('ok');
    expect(asked).toBe(2);
  });

  it('reports a failure when any refetch fails, whether it resolves with the error or throws', async () => {
    listen(async () => undefined);
    listen(async () => new ApiError(503, 'dependency_unavailable', 'try later'));
    expect(await refreshScreen()).toBe('failed');
    subscriptions.splice(0).forEach((off) => off());
    listen(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await dataRefresh.emit()).toHaveLength(1);
    expect(await refreshScreen()).toBe('failed');
    subscriptions.splice(0).forEach((off) => off());
    listen(() => {
      throw new Error('boom');
    });
    expect(await refreshScreen()).toBe('failed');
  });

  it('recognises an ended session, and does not mistake a refused request for one', async () => {
    listen(async () => new ApiError(403, 'forbidden', 'not permitted'));
    expect(await refreshScreen()).toBe('failed');
    listen(async () => new ApiError(401, 'error', 'request failed (401)'));
    expect(await refreshScreen()).toBe('signed_out');
  });
});

describe('fields that hold a refresh back', () => {
  const field = (tagName: string, type = '', inSearch = false) => ({ tagName, type, closest: (sel: string) => (inSearch && sel === '[role="search"]' ? {} : null) }) as unknown as Element;

  it('holds back while the user types into a form, so nothing they typed is disturbed', () => {
    expect(isEditing(field('TEXTAREA'))).toBe(true);
    expect(isEditing(field('INPUT', 'text'))).toBe(true);
    expect(isEditing(field('INPUT', 'date'))).toBe(true);
    expect(isEditing(field('INPUT', 'number'))).toBe(true);
  });

  it('does not hold back for controls with no typed text, or for search and filter fields', () => {
    expect(isEditing(null)).toBe(false);
    expect(isEditing(field('BUTTON'))).toBe(false);
    expect(isEditing(field('SELECT'))).toBe(false);
    expect(isEditing(field('INPUT', 'checkbox'))).toBe(false);
    expect(isEditing(field('INPUT', 'radio'))).toBe(false);
    expect(isEditing(field('INPUT', 'search'))).toBe(false);
    expect(isEditing(field('INPUT', 'text', true))).toBe(false);
    expect(isEditing(field('INPUT', 'date', true))).toBe(false);
  });
});

describe('audit log refresh', () => {
  const ev = (eventId: string) => ({ eventId }) as never;

  it('adds new events above those already listed, keeping older pages and repeating nothing', () => {
    const listed = [ev('c'), ev('b'), ev('a'), ev('older-1'), ev('older-2')];
    expect(mergeNewest([ev('e'), ev('d'), ev('c'), ev('b')], listed).map((e) => e.eventId)).toEqual(['e', 'd', 'c', 'b', 'a', 'older-1', 'older-2']);
    expect(mergeNewest([ev('c'), ev('b')], listed)).toEqual(listed);
    expect(mergeNewest([], listed)).toEqual(listed);
    expect(mergeNewest([ev('x')], []).map((e) => e.eventId)).toEqual(['x']);
  });
});
