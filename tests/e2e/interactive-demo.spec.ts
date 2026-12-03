// SPDX-License-Identifier: Apache-2.0
// Interactive demo E2E against the local interactive demo server:
// anonymous sessions, per-visitor workspaces, server-side roles, simulated agents.
import { expect, test, type Page } from '@playwright/test';

async function land(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('interactive-demo-banner')).toContainText('Interactive demo — fictional company, simulated agents and costs; no real external actions.');
  await expect(page.getByTestId('current-user')).toContainText('CEO');
}

async function viewAs(page: Page, role: 'ceo' | 'cfo' | 'cto' | 'compliance', label: string) {
  await page.getByTestId('demo-role').selectOption(role);
  await expect(page.getByTestId('current-user')).toContainText(label);
}

async function pause(page: Page) {
  const pauseBtn = page.getByTestId('sim-pause');
  if (await pauseBtn.isVisible()) await pauseBtn.click();
  await expect(page.getByTestId('sim-play')).toBeVisible();
}

test('anonymous visitor lands on the seeded console with the CEO dashboard and release version', async ({ page }) => {
  await land(page);
  await expect(page.getByTestId('demo-release')).toContainText(/Release \d+\.\d+\.\d+ \(([0-9a-f]{7}|unknown commit)\)/);
  // The logo leads back to the website, not to a screen of the demo.
  await expect(page.getByTestId('brand-website')).toHaveAttribute('href', 'https://agentcontrolplane.app/');
  await expect(page.getByRole('tab', { name: 'CEO dashboard' })).toBeVisible();
  await expect(page.getByText('Registered agents').first()).toBeVisible();
  // CEO has no mutation controls: no Policies navigation and no Suspend button.
  await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Policies' })).toHaveCount(0);
  await page.goto('/agents/sales-proposal-assistant');
  await expect(page.getByRole('heading', { name: /Sales Proposal Assistant/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Suspend', exact: true })).toHaveCount(0);
  // Production sign-out is not offered; customer login endpoints are not used.
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});

test('four roles show different dashboards and allowed actions', async ({ page }) => {
  await land(page);
  await viewAs(page, 'cfo', 'CFO');
  await expect(page.getByRole('tab', { name: 'CFO dashboard' })).toBeVisible();
  await page.goto('/policies');
  await page.getByLabel('Document').selectOption('budgets');
  await expect(page.getByLabel('budgets.md')).toHaveValue(/kind: Budgets/);
  await page.goto('/agents/sales-proposal-assistant');
  await expect(page.getByRole('button', { name: 'Suspend', exact: true })).toHaveCount(0);

  await page.goto('/overview');
  await viewAs(page, 'cto', 'CTO');
  await expect(page.getByRole('tab', { name: 'CTO dashboard' })).toBeVisible();
  await page.goto('/agents/sales-proposal-assistant');
  await expect(page.getByRole('button', { name: 'Suspend', exact: true })).toBeVisible();

  await page.goto('/overview');
  await viewAs(page, 'compliance', 'Compliance');
  await expect(page.getByRole('tab', { name: 'Compliance dashboard' })).toBeVisible();
  await page.goto('/approvals');
  await page.getByRole('link', { name: /outbound-email/ }).first().click();
  await page.getByRole('button', { name: 'Approve exact action' }).click();
  await expect(page.getByRole('status').filter({ hasText: /approved/i }).first()).toBeVisible();
});

test('two browser contexts are isolated; two tabs of one context share a workspace', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  await land(pa);
  await land(pb);
  // A (CTO) suspends an agent.
  await viewAs(pa, 'cto', 'CTO');
  await pa.goto('/agents/sales-proposal-assistant');
  await pa.getByRole('button', { name: 'Suspend', exact: true }).click();
  const dialog = pa.getByRole('dialog');
  await dialog.getByLabel('Reason (required)').fill('Context A investigation');
  await dialog.getByRole('button', { name: 'Suspend now' }).click();
  await expect(pa.getByTestId('agent-card-full').getByTestId('agent-status')).toContainText('suspended');
  // A (CFO) lowers the organisation budget.
  await pa.goto('/overview');
  await viewAs(pa, 'cfo', 'CFO');
  await pa.goto('/policies');
  await pa.getByLabel('Document').selectOption('budgets');
  const editor = pa.getByLabel('budgets.md');
  await expect(editor).toHaveValue(/organisationMonthlyLimitMicroUsd/);
  const text = await editor.inputValue();
  await editor.fill(text.replace(/organisationMonthlyLimitMicroUsd: \d+/, 'organisationMonthlyLimitMicroUsd: 1000000'));
  await pa.getByRole('button', { name: /Upload draft/ }).click();
  await pa.getByTestId('activate-config').click();
  await expect(pa.getByRole('status').filter({ hasText: 'Activated revision' })).toBeVisible();

  // B still sees the baseline in the UI and through the API (its own cookie only).
  await viewAs(pb, 'cto', 'CTO');
  await pb.goto('/agents/sales-proposal-assistant');
  await expect(pb.getByTestId('agent-card-full').getByTestId('agent-status')).toContainText('production active');
  const bAgent = await pb.request.get('/api/v1/agents/sales-proposal-assistant');
  expect((await bAgent.json()).data.state).toBe('production_active');
  const aAgent = await pa.request.get('/api/v1/agents/sales-proposal-assistant');
  expect((await aAgent.json()).data.state).toBe('suspended');
  // Same context, second tab: sees A's change.
  const pa2 = await a.newPage();
  await pa2.goto('/agents/sales-proposal-assistant');
  await expect(pa2.getByTestId('agent-card-full').getByTestId('agent-status')).toContainText('suspended');
  // Direct API mutation without the CSRF token is refused.
  const forged = await pb.request.post('/api/v1/agents/sales-proposal-assistant/suspend', { data: { reason: 'no csrf token' } });
  expect(forged.status()).toBe(403);
  await a.close();
  await b.close();
});

test('pause, step and speed control simulated time; the live feed shows new events', async ({ page }) => {
  await land(page);
  await pause(page);
  const clock = page.getByTestId('sim-clock');
  const before = await clock.innerText();
  await page.getByTestId('feed-toggle').click();
  await expect(page.getByTestId('demo-feed')).toBeVisible();
  const initial = await page.getByTestId('demo-event').count();
  for (let i = 0; i < 4; i++) {
    await page.getByTestId('sim-step').click();
    await expect(page.getByTestId('sim-step')).toBeEnabled();
  }
  await expect(clock).not.toHaveText(before);
  await expect.poll(async () => page.getByTestId('demo-event').count()).toBeGreaterThan(initial);
  await page.getByTestId('sim-speed').selectOption('20');
  await expect(page.getByTestId('sim-speed')).toHaveValue('20');
  await page.getByTestId('sim-play').click();
  await expect(page.getByTestId('sim-pause')).toBeVisible();
  await expect(page.getByTestId('sim-step')).toBeDisabled();
});

test('reset with confirmation restores the baseline', async ({ page }) => {
  await land(page);
  await viewAs(page, 'cto', 'CTO');
  await page.goto('/agents/sales-proposal-assistant');
  await page.getByRole('button', { name: 'Suspend', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Reason (required)').fill('Before reset');
  await page.getByRole('dialog').getByRole('button', { name: 'Suspend now' }).click();
  await expect(page.getByTestId('agent-card-full').getByTestId('agent-status')).toContainText('suspended');
  await page.getByTestId('demo-reset').click();
  await expect(page.getByRole('dialog', { name: 'Reset the demo?' })).toBeVisible();
  await page.getByTestId('demo-reset-confirm').click();
  await expect(page.getByTestId('current-user')).toContainText('CTO');
  await page.goto('/agents/sales-proposal-assistant');
  await expect(page.getByTestId('agent-card-full').getByTestId('agent-status')).toContainText('production active');
});

test('guided tour is optional and explains rather than changes settings', async ({ page }) => {
  await land(page);
  await page.getByTestId('tour-open').click();
  await expect(page.getByTestId('demo-tour')).toContainText('Suspend an agent (CTO)');
  for (let i = 0; i < 4; i++) await page.getByTestId('tour-next').click();
  await expect(page.getByTestId('demo-tour')).toContainText('Installation guide');
  await page.getByTestId('tour-skip').click();
  await expect(page.getByTestId('demo-tour')).toHaveCount(0);
  // The tour did not change the viewing role.
  await expect(page.getByTestId('current-user')).toContainText('CEO');
});

test('the demo serves the real console build (same bundle as the installed product)', async ({ request }) => {
  const demoHtml = await (await request.get('/')).text();
  const localPort = Number(process.env.ACP_E2E_PORT ?? 8788);
  const productHtml = await (await request.get(`http://127.0.0.1:${localPort}/`)).text();
  const assets = (html: string) => [...html.matchAll(/\/assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g)].map((m) => m[0]).sort();
  expect(assets(demoHtml).length).toBeGreaterThan(0);
  expect(assets(demoHtml)).toEqual(assets(productHtml));
  // Machine and deployment APIs do not exist in demo mode.
  expect((await request.post('/agent/v1/runs', { data: {} })).status()).toBe(404);
  expect((await request.get('/deploy/v1/agents/x/releases/1/manifest')).status()).toBe(404);
});

test('agents say how they are controlled: managed and registered-only are told apart, filtered and sorted', async ({ page }) => {
  await land(page);
  await pause(page);
  await page.goto('/agents');
  const cards = page.getByTestId('agent-card');
  await expect(cards).toHaveCount(16);
  await expect(page.locator('[data-testid="agent-control"][data-control="registered"]')).toHaveCount(3);
  // A managed role in the demo is checked by a simulated controller, and the card says so.
  await expect(cards.filter({ hasText: 'Invoice Processing' }).getByTestId('agent-control')).toContainText('IAM managed by ACP');
  await expect(cards.filter({ hasText: 'Invoice Processing' }).getByTestId('agent-control')).toContainText('Role simulated, not AWS evidence');

  await page.getByLabel('Control', { exact: true }).selectOption('registered');
  await expect(cards).toHaveCount(3);
  await expect(page.locator('[data-testid="agent-control"][data-control="managed"]')).toHaveCount(0);
  await page.getByLabel('Control', { exact: true }).selectOption('managed');
  await expect(cards).toHaveCount(13);
  await page.getByLabel('Control', { exact: true }).selectOption('');

  // Sorted by control, strongest first: the registered-only agents come last, and first when the order is turned.
  await page.getByLabel('Sort agents by').selectOption('control');
  await expect(cards.nth(0).getByTestId('agent-control')).toHaveAttribute('data-control', 'managed');
  await expect(cards.nth(12).getByTestId('agent-control')).toHaveAttribute('data-control', 'managed');
  await expect(cards.nth(13).getByTestId('agent-control')).toHaveAttribute('data-control', 'registered');
  await page.getByTestId('agent-sort-dir').click();
  await expect(cards.nth(0).getByTestId('agent-control')).toHaveAttribute('data-control', 'registered');
  await expect(cards.nth(2).getByTestId('agent-control')).toHaveAttribute('data-control', 'registered');
  await expect(cards.nth(3).getByTestId('agent-control')).toHaveAttribute('data-control', 'managed');
});


test('too many requests during start-up is said as such and retried, not reported as a full demo', async ({ page }) => {
  // The first workspace request is refused the way the per-workspace request allowance refuses it.
  let refused = 0;
  await page.route('**/api/v1/me', (route) => {
    if (refused++ === 0) return route.fulfill({ status: 429, json: { error: { code: 'rate_limited', message: 'Too many requests; slow down.', retryable: true } } });
    return route.continue();
  });
  await page.goto('/');
  await expect(page.getByTestId('demo-retrying')).toContainText('Too many requests in the last minute. Retrying in a few seconds.');
  await expect(page.getByText(/at capacity/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  // Nobody presses anything: the console opens by itself on the next try.
  await expect(page.getByTestId('current-user')).toContainText('CEO', { timeout: 15_000 });
  expect(refused).toBeGreaterThan(1);
});

test('the releases screen loads its data in a few requests', async ({ page }) => {
  await land(page);
  await pause(page);
  await viewAs(page, 'cto', 'CTO');
  const calls: string[] = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (path.includes('/api/v1/')) calls.push(path.slice(path.indexOf('/api/v1/')));
  });
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Sandbox & Releases' }).click();
  await expect(page.getByRole('heading', { name: 'Sandbox & Releases' })).toBeVisible();
  await expect(page.getByRole('table').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(calls).toContain('/api/v1/releases');
  // One request for the versions and runs of every agent, one for approvals: not one set per agent.
  expect(calls.filter((c) => /^\/api\/v1\/agents\/[^/]+\/(versions|runs)/.test(c))).toEqual([]);
  expect(calls.length).toBeLessThan(8);
});
