// SPDX-License-Identifier: Apache-2.0
// Interactive demo E2E against the local interactive demo server: anonymous sessions, per-visitor
// workspaces, server-side roles, and a fictional company whose figures are fixed as of one date.
import { expect, test, type Page } from '@playwright/test';
import { SUSPENSION_NOTICE, agentStatus } from './helpers';

const AGENT = '/agents/sales-proposal-assistant';

async function land(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('interactive-demo-banner')).toHaveText('Interactive demo — fictional company and figures; nothing here is connected to a real system.');
  await expect(page.getByTestId('current-user')).toContainText('CEO');
}

async function viewAs(page: Page, role: 'ceo' | 'cfo' | 'cto' | 'compliance', label: string) {
  await page.getByTestId('demo-role').selectOption(role);
  await expect(page.getByTestId('current-user')).toContainText(label);
}

async function suspend(page: Page, reason: string) {
  await page.goto(AGENT);
  await page.getByRole('button', { name: 'Suspend', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason (required)').fill(reason);
  await dialog.getByRole('button', { name: 'Record suspension' }).click();
  await expect(page.getByTestId('suspension-notice')).toHaveText(SUSPENSION_NOTICE);
  await expect(agentStatus(page)).toContainText(/suspended/i);
}

test('anonymous visitor lands on the seeded console with the CEO dashboard, the date of its figures and the release version', async ({ page }) => {
  await land(page);
  await expect(page.getByTestId('demo-release')).toContainText(/Release \d+\.\d+\.\d+ \(([0-9a-f]{7}|unknown commit)\)/);
  // The logo leads back to the website, not to a screen of the demo.
  await expect(page.getByTestId('brand-website')).toHaveAttribute('href', 'https://agentcontrolplane.app/');
  await expect(page.getByRole('tab', { name: 'CEO dashboard' })).toBeVisible();
  await expect(page.getByText('Registered agents').first()).toBeVisible();
  // The figures are fixed as of one date: there is no simulation to play, pause or step, and no event feed.
  await expect(page.getByTestId('demo-as-of')).toHaveText('Figures as of 30 November 2026');
  for (const gone of ['sim-play', 'sim-pause', 'sim-step', 'sim-speed', 'sim-clock', 'feed-toggle', 'demo-feed']) await expect(page.getByTestId(gone)).toHaveCount(0);
  // The CEO reads and changes nothing.
  await page.goto(AGENT);
  await expect(page.getByRole('heading', { name: /Sales Proposal Assistant/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Suspend', exact: true })).toHaveCount(0);
  // Production sign-out is not offered; customer login endpoints are not used.
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});

test('four roles show different dashboards, navigation and allowed actions', async ({ page }) => {
  await land(page);
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await viewAs(page, 'cfo', 'CFO');
  await expect(page.getByRole('tab', { name: 'CFO dashboard' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Finance' })).toBeVisible();
  await page.goto(AGENT);
  await expect(page.getByRole('button', { name: 'Suspend', exact: true })).toHaveCount(0);

  await page.goto('/overview');
  await viewAs(page, 'cto', 'CTO');
  await expect(page.getByRole('tab', { name: 'CTO dashboard' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Finance' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Audit' })).toBeVisible();
  await page.goto(AGENT);
  await expect(page.getByRole('button', { name: 'Suspend', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible();

  await page.goto('/overview');
  await viewAs(page, 'compliance', 'Compliance');
  await expect(page.getByRole('tab', { name: 'Compliance dashboard' })).toBeVisible();
  await page.goto(AGENT);
  await expect(page.getByRole('button', { name: 'Suspend', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
});

test('every entry in the demo is labelled Declared, and none is said to be connected', async ({ page }) => {
  await land(page);
  await page.goto('/agents');
  const cards = page.getByTestId('agent-card');
  await expect(cards).toHaveCount(16);
  await expect(page.locator('[data-testid="agent-coverage"][data-coverage="declared"]')).toHaveCount(16);
  await expect(page.getByText('Agent Control Plane is not connected to the tools themselves')).toBeVisible();
  await page.goto(AGENT);
  await expect(page.getByTestId('coverage-explanation')).toContainText('Agent Control Plane is not connected to this tool');
});

test('two browser contexts are isolated; two tabs of one context share a workspace', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  await land(pa);
  await land(pb);
  // A (CTO) records a suspension.
  await viewAs(pa, 'cto', 'CTO');
  await suspend(pa, 'Context A investigation');

  // B still sees the baseline in the UI and through the API (its own cookie only).
  await viewAs(pb, 'cto', 'CTO');
  await pb.goto(AGENT);
  await expect(agentStatus(pb)).toContainText(/active/i);
  const bAgent = await pb.request.get('/api/v1/agents/sales-proposal-assistant');
  expect((await bAgent.json()).data.state).toBe('active');
  const aAgent = await pa.request.get('/api/v1/agents/sales-proposal-assistant');
  expect((await aAgent.json()).data.state).toBe('suspended');
  // Same context, second tab: sees A's change.
  const pa2 = await a.newPage();
  await pa2.goto(AGENT);
  await expect(agentStatus(pa2)).toContainText(/suspended/i);
  // Direct API mutation without the CSRF token is refused.
  const forged = await pb.request.post('/api/v1/agents/sales-proposal-assistant/suspend', { data: { reason: 'no csrf token' } });
  expect(forged.status()).toBe(403);
  await a.close();
  await b.close();
});

test('start fresh, after confirmation, restores the original company and keeps the role', async ({ page }) => {
  await land(page);
  await viewAs(page, 'cto', 'CTO');
  await suspend(page, 'Before starting fresh');
  await page.getByTestId('demo-reset').click();
  await expect(page.getByRole('dialog', { name: 'Start fresh?' })).toBeVisible();
  await page.getByTestId('demo-reset-confirm').click();
  await expect(page.getByRole('dialog', { name: 'Start fresh?' })).toHaveCount(0);
  await expect(page.getByTestId('current-user')).toContainText('CTO');
  await page.goto(AGENT);
  await expect(agentStatus(page)).toContainText(/active/i);
  // The fresh workspace takes changes again (its CSRF token is the new one).
  await suspend(page, 'After starting fresh');
});

test('guided tour is optional, explains the static demo and changes role only when asked', async ({ page }) => {
  await land(page);
  await page.getByTestId('tour-open').click();
  const tour = page.getByTestId('demo-tour');
  await expect(tour).toContainText('One place for every AI tool (CEO)');
  await expect(tour).not.toContainText(/simulat|press play|approv/i);
  for (let i = 0; i < 4; i++) await page.getByTestId('tour-next').click();
  await expect(tour).toContainText('Start fresh whenever you like');
  await expect(tour.getByRole('link', { name: 'Source code' })).toBeVisible();
  await page.getByTestId('tour-skip').click();
  await expect(tour).toHaveCount(0);
  // Reading the tour did not change the viewing role.
  await expect(page.getByTestId('current-user')).toContainText('CEO');

  // A step's button takes the visitor there, as the role it names.
  await page.getByTestId('tour-open').click();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'View as CFO and open Finance' }).click();
  await expect(page.getByTestId('current-user')).toContainText('CFO');
  await expect(page).toHaveURL(/\/finance$/);
  await expect(page.getByRole('heading', { name: 'Finance' })).toBeVisible();
});

test('the demo serves the real console build (same bundle as the installed product)', async ({ request }) => {
  const demoHtml = await (await request.get('/')).text();
  const localPort = Number(process.env.ACP_E2E_PORT ?? 8788);
  const productHtml = await (await request.get(`http://127.0.0.1:${localPort}/`)).text();
  const assets = (html: string) => [...html.matchAll(/\/assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g)].map((m) => m[0]).sort();
  expect(assets(demoHtml).length).toBeGreaterThan(0);
  expect(assets(demoHtml)).toEqual(assets(productHtml));
  // There is no machine API, deployment API or simulation in the demo: nothing accepts a call there.
  for (const path of ['/agent/v1/runs', '/deploy/v1/agents/x/releases']) expect([404, 405]).toContain((await request.post(path, { data: {} })).status());
  expect((await request.get('/demo/v1/simulation')).status()).toBe(404);
  expect((await request.post('/demo/v1/simulation/tick', { data: {} })).status()).toBe(404);
  expect((await request.get('/demo/v1/events')).status()).toBe(404);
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
