// SPDX-License-Identifier: Apache-2.0
// Background refresh of the installed console (local demo server). The page's clock is driven by the test;
// the exact schedule and back-off are covered by apps/console/test/refresh.test.ts.
import { expect, test, type Page } from '@playwright/test';
import { agentStatus, signInAs } from './helpers';

const AGENT = 'invoice-review';
const agentRead = (url: URL) => url.pathname.endsWith(`/api/v1/agents/${AGENT}`);

async function openAgent(page: Page) {
  await page.clock.install();
  await signInAs(page, 'ceo');
  await page.goto(`/agents/${AGENT}`);
  await expect(agentStatus(page)).toContainText(/active/i);
}

const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

test('an agent’s page refreshes itself every 30 seconds without a reload', async ({ page }) => {
  await openAgent(page);
  // From here on the server reports the agent as suspended, as if a colleague had recorded it.
  await page.route(agentRead, async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, data: { ...body.data, state: 'suspended', suspendedReason: 'Recorded by a colleague' } } });
  });
  await page.clock.runFor(28_000);
  await expect(agentStatus(page)).toContainText(/active/i);
  await page.clock.runFor(4_000);
  await expect(agentStatus(page)).toContainText(/suspended/i);
  await expect(page.getByText('Suspended: Recorded by a colleague')).toBeVisible();
});

test('a hidden tab does not refresh, and refreshes at once when it is returned to', async ({ page }) => {
  await openAgent(page);
  let calls = 0;
  page.on('request', (r) => {
    if (agentRead(new URL(r.url()))) calls += 1;
  });
  await setVisibility(page, 'hidden');
  await page.clock.runFor(120_000);
  await page.waitForTimeout(200);
  expect(calls).toBe(0);
  await setVisibility(page, 'visible');
  await expect.poll(() => calls).toBe(1);
});

test('failed refreshes keep the last data, say so and recover; an ended session stops refreshing', async ({ page }) => {
  await openAgent(page);
  const status = page.getByTestId('refresh-status');
  let server: 'down' | 'up' | 'signed-out' = 'down';
  let calls = 0;
  await page.route(agentRead, (route) => {
    calls += 1;
    if (server === 'up') return route.continue();
    return route.fulfill({ status: server === 'down' ? 503 : 401, json: { error: { code: server === 'down' ? 'dependency_unavailable' : 'unauthenticated', message: 'unavailable' } } });
  });
  /** Moves the page's clock on in steps until the assertion holds. */
  const eventually = (assertion: () => Promise<void>) =>
    expect(async () => {
      await page.clock.runFor(5_000);
      await assertion();
    }).toPass({ intervals: [100], timeout: 30_000 });

  await eventually(() => expect(status).toContainText('may be out of date', { timeout: 250 }));
  await expect(agentStatus(page)).toContainText(/active/i);

  server = 'up';
  await eventually(() => expect(status).toHaveCount(0, { timeout: 250 }));
  await expect(agentStatus(page)).toContainText(/active/i);

  server = 'signed-out';
  await eventually(() => expect(status).toContainText('Your sign-in has ended', { timeout: 250 }));
  await expect(status.getByRole('button', { name: 'Sign in again' })).toBeVisible();
  // Nothing more is requested: neither on the timer nor on return to the tab.
  const before = calls;
  await page.clock.runFor(600_000);
  await setVisibility(page, 'visible');
  await page.waitForTimeout(200);
  expect(calls).toBe(before);
});
