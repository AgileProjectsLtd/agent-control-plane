// SPDX-License-Identifier: Apache-2.0
// Background refresh of the installed console (local demo server). The page's clock is driven by the test;
// the exact schedule and back-off are covered by apps/console/test/refresh.test.ts.
import { expect, test, type Page } from '@playwright/test';
import { signInAs } from './helpers';

const approvalsList = (url: URL) => url.pathname.endsWith('/api/v1/approvals');

async function openApprovals(page: Page) {
  await page.clock.install();
  await signInAs(page, 'approver');
  await page.getByRole('link', { name: 'Approvals' }).click();
  const request = page.getByRole('link', { name: /simulated-email/ }).first();
  await expect(request).toBeVisible();
  return request;
}

const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

test('the approvals queue refreshes itself every 15 seconds without a reload', async ({ page }) => {
  const request = await openApprovals(page);
  // From here on the server reports an empty queue, as if a colleague had decided the request.
  await page.route(approvalsList, (route) => route.fulfill({ json: { data: [] } }));
  await page.clock.runFor(14_000);
  await expect(request).toBeVisible();
  await page.clock.runFor(2_000);
  await expect(page.getByText('No pending approvals')).toBeVisible();
});

test('a hidden tab does not refresh, and refreshes at once when it is returned to', async ({ page }) => {
  await openApprovals(page);
  let calls = 0;
  page.on('request', (r) => {
    if (approvalsList(new URL(r.url()))) calls += 1;
  });
  await setVisibility(page, 'hidden');
  await page.clock.runFor(120_000);
  await page.waitForTimeout(200);
  expect(calls).toBe(0);
  await setVisibility(page, 'visible');
  await expect.poll(() => calls).toBe(1);
});

test('failed refreshes keep the last data, say so and recover; an ended session stops refreshing', async ({ page }) => {
  const request = await openApprovals(page);
  const status = page.getByTestId('refresh-status');
  let server: 'down' | 'up' | 'signed-out' = 'down';
  let calls = 0;
  await page.route(approvalsList, (route) => {
    calls += 1;
    if (server === 'up') return route.continue();
    return route.fulfill({ status: server === 'down' ? 503 : 401, json: { error: { code: server === 'down' ? 'dependency_unavailable' : 'unauthenticated', message: 'unavailable' } } });
  });
  /** Moves the page's clock on in steps until the assertion holds. */
  const eventually = (assertion: () => Promise<void>) =>
    expect(async () => {
      await page.clock.runFor(5_000);
      await assertion();
    }).toPass({ intervals: [100], timeout: 20_000 });

  await eventually(() => expect(status).toContainText('may be out of date', { timeout: 250 }));
  await expect(request).toBeVisible();

  server = 'up';
  await eventually(() => expect(status).toHaveCount(0, { timeout: 250 }));
  await expect(request).toBeVisible();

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
