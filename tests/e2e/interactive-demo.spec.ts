// SPDX-License-Identifier: Apache-2.0
// The anonymous interactive demo against the local interactive demo server: a visit with no sign-in, a
// private copy of a made-up organisation, and a choice of person to look as. Nothing in it is real.
import { expect, test, type Page } from '@playwright/test';
import { PAUSE_NOTICE, navLabels, open, openUseCase } from './helpers';

const BANNER = /^Interactive demo — fictional organisation and figures; nothing here is connected to a real system\.$/;
const USE_CASE = 'Consult notes scribe';
const USE_CASE_ID = 'consult-notes-scribe';
type Role = 'ceo' | 'cfo' | 'cto' | 'compliance' | 'owner' | 'administrator';

async function land(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('interactive-demo-banner')).toHaveText(BANNER);
  await expect(page.getByTestId('current-user')).toContainText('Helen Marsh');
}

/** Chooses whose eyes to look through; every person of the demo is made up. */
async function lookAs(page: Page, role: Role, name: string) {
  await page.getByTestId('demo-role').selectOption(role);
  await expect(page.getByTestId('current-user')).toContainText(name);
}

async function pause(page: Page, reason: string) {
  await openUseCase(page, USE_CASE);
  await page.getByTestId('pause-use-case').click();
  await page.getByTestId('pause-reason').fill(reason);
  await page.getByTestId('pause-confirm').click();
  await expect(page.getByTestId('use-case-state')).toHaveText('Paused');
}

test('a visitor lands in the example as its Chief executive, told that it is made up and temporary', async ({ page }) => {
  await land(page);
  await expect(page.getByTestId('demo-temporary')).toContainText('temporary');
  await expect(page.getByTestId('current-user')).toContainText('Chief executive');
  await expect(page.getByTestId('workspace-name')).toHaveText('Wattlebrook Veterinary Group');
  await expect(page.getByTestId('demo-release')).toContainText(/Release \d+\.\d+\.\d+ \(([0-9a-f]{7}|unknown commit)\)/);
  await expect(page.getByTestId('demo-as-of')).toContainText(/Figures as of \d{1,2} \w+ \d{4}/);
  // The logo leads back to the website, not to a screen of the demo.
  await expect(page.getByTestId('brand-website')).toHaveAttribute('href', 'https://agentcontrolplane.app/');
  await expect(page.getByRole('tabpanel', { name: 'Chief executive' })).toBeVisible();
  await expect(page.getByTestId('dashboard-question')).toBeVisible();
  // There is no sign-in in the demo, so nothing to sign out of, and no other organisation to go to.
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  for (const gone of ['workspace-switch', 'my-organisations', 'invitations-waiting', 'setup-checklist', 'welcome']) await expect(page.getByTestId(gone)).toHaveCount(0);
  // The Chief executive reads and changes nothing.
  await openUseCase(page, USE_CASE);
  await expect(page.getByTestId('use-case-page')).toContainText('Declared');
  for (const action of ['edit-use-case', 'pause-use-case', 'retire-use-case']) await expect(page.getByTestId(action)).toHaveCount(0);
});

test('two people of the example see different screens and may do different things', async ({ page }) => {
  await land(page);
  expect(await navLabels(page)).toEqual(['Overview', 'Use cases', 'Approvals', 'Rules', 'People']);

  // The Finance lead: the Finance view, and the screen where cost and benefits are kept.
  await lookAs(page, 'cfo', 'Marcus Oyelaran');
  await expect(page.getByRole('tabpanel', { name: 'Finance' })).toBeVisible();
  expect(await navLabels(page)).toEqual(['Overview', 'Use cases', 'Approvals', 'Cost and value', 'Rules', 'People']);
  await open(page, 'Cost and value');
  await expect(page.getByTestId('budgets')).toBeVisible();
  await expect(page.getByTestId(`spent-${USE_CASE_ID}`)).toContainText('$');
  await openUseCase(page, USE_CASE);
  await expect(page.getByTestId('pause-use-case')).toHaveCount(0);

  // The IT lead: the IT view and the audit record, and may pause a use case. Pausing is a record, not a switch.
  await lookAs(page, 'cto', 'Priya Raman');
  await expect(page.getByRole('tabpanel', { name: 'IT' })).toBeVisible();
  expect(await navLabels(page)).toEqual(['Overview', 'Use cases', 'Approvals', 'AWS agents', 'Cost and value', 'Rules', 'Audit', 'People']);
  await pause(page, 'Trying the demo');
  await expect(page.getByTestId('pause-notice')).toContainText(PAUSE_NOTICE);
  // The Finance lead sees the IT lead's change: both are looking at the visitor's own copy.
  await lookAs(page, 'cfo', 'Marcus Oyelaran');
  await openUseCase(page, USE_CASE);
  await expect(page.getByTestId('use-case-state')).toHaveText('Paused');
});

test('the one use case linked to an AWS agent is linked to a simulated one, and every screen that shows it says so', async ({ page }) => {
  await land(page);
  await lookAs(page, 'cto', 'Priya Raman');
  await open(page, 'AWS agents');
  await expect(page.getByTestId('aws-simulated')).toContainText('Nothing on this page was read from a real AWS account, and nothing is switched at one.');
  await expect(page.getByTestId('aws-agent-count')).toHaveText('2');
  await expect(page.getByTestId('aws-unregistered')).toContainText('1 agent');
  await openUseCase(page, 'Client enquiry assistant');
  await expect(page.getByTestId('use-case-coverage')).toHaveText('Enforced (simulated)');
  await expect(page.getByTestId('aws-link-simulated')).toBeVisible();
  await page.getByTestId('pause-use-case').click();
  await expect(page.getByTestId('pause-effect')).toContainText('Simulated: no real AWS agent is switched.');
  await page.getByTestId('pause-reason').fill('Trying the demo');
  await page.getByTestId('pause-confirm').click();
  await expect(page.getByTestId('use-case-state')).toHaveText('Paused');
  await expect(page.getByTestId('pause-notice')).toContainText('Simulated');
  await expect(page.getByTestId('aws-link')).toHaveAttribute('data-reported', 'off');
  // Every other entry is still only declared.
  await openUseCase(page, USE_CASE);
  await expect(page.getByTestId('use-case-coverage')).toHaveText('Declared');
  await expect(page.getByTestId('aws-link')).toHaveCount(0);
});

test('what the demo refuses is not offered: no inviting, no changing people, no deleting, no second organisation', async ({ page }) => {
  await land(page);
  await lookAs(page, 'administrator', 'Jo Petrakis');
  await open(page, 'People');
  await expect(page.getByTestId('member-helen.marsh@wattlebrook.example')).toBeVisible();
  for (const hidden of ['invite-form', 'send-invitation', 'change-roles-helen.marsh@wattlebrook.example', 'remove-helen.marsh@wattlebrook.example']) await expect(page.getByTestId(hidden)).toHaveCount(0);
  await open(page, 'Settings');
  await expect(page.getByTestId('organisation-form')).toBeVisible();
  await expect(page.getByTestId('delete-workspace')).toHaveCount(0);
  // The service refuses them as well, in words a visitor can act on.
  const token = await page.evaluate(async () => ((await (await fetch('demo/v1/session')).json()) as { data: { csrfToken: string } }).data.csrfToken);
  const origin = new URL(page.url()).origin;
  const refused = await page.request.post('/api/v1/invitations', { headers: { 'x-acp-csrf': token, origin }, data: { email: 'someone@example.org', roles: ['owner'] } });
  expect(refused.status()).toBe(403);
  expect((await refused.json()).error.message).toMatch(/^Not available in the demo/);
});

test('two visitors each have their own copy; two tabs of one visitor share theirs', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  await land(pa);
  await land(pb);
  await lookAs(pa, 'cto', 'Priya Raman');
  await pause(pa, 'Visitor A is trying the demo');

  // B still sees the original, on screen and through the API (its own cookie only).
  await lookAs(pb, 'cto', 'Priya Raman');
  await openUseCase(pb, USE_CASE);
  await expect(pb.getByTestId('use-case-state')).toHaveText('Live');
  expect((await (await pb.request.get(`/api/v1/use-cases/${USE_CASE_ID}`)).json()).data.state).toBe('live');
  expect((await (await pa.request.get(`/api/v1/use-cases/${USE_CASE_ID}`)).json()).data.state).toBe('paused');
  // Same visitor, second tab: sees their own change.
  const pa2 = await a.newPage();
  await pa2.goto(`/use-cases/${USE_CASE_ID}`);
  await expect(pa2.getByTestId('use-case-state')).toHaveText('Paused');
  // A change sent without the visit's token is refused.
  const forged = await pb.request.post(`/api/v1/use-cases/${USE_CASE_ID}/pause`, { data: { reason: 'no token sent' } });
  expect(forged.status()).toBe(403);
  await a.close();
  await b.close();
});

test('start fresh, after confirmation, puts the original example back and keeps the person looked as', async ({ page }) => {
  await land(page);
  await lookAs(page, 'cto', 'Priya Raman');
  await pause(page, 'Before starting fresh');
  await page.getByTestId('demo-reset').click();
  await expect(page.getByRole('dialog', { name: 'Start fresh?' })).toBeVisible();
  await page.getByTestId('demo-reset-confirm').click();
  await expect(page.getByRole('dialog', { name: 'Start fresh?' })).toHaveCount(0);
  await expect(page.getByTestId('current-user')).toContainText('Priya Raman');
  await openUseCase(page, USE_CASE);
  await expect(page.getByTestId('use-case-state')).toHaveText('Live');
  // The fresh copy takes changes again (its token is the new one).
  await pause(page, 'After starting fresh');
});

test('the register opens as use-case cards; choosing the list is remembered; a use case’s page opens with its card', async ({ page }) => {
  await land(page);
  await lookAs(page, 'cto', 'Priya Raman');
  await open(page, 'Use cases');
  // Cards first: one for every use case, each saying who owns it, where approval stands and last month's figures.
  const cards = page.getByTestId('use-case-cards');
  await expect(cards.getByTestId('use-case-card')).toHaveCount(15);
  await expect(page.getByRole('table', { name: 'Use cases' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cards' })).toHaveAttribute('aria-pressed', 'true');
  const card = cards.locator(`[data-use-case="${USE_CASE_ID}"]`);
  for (const part of ['Use-case card', USE_CASE, 'Sarah Lindqvist', 'Owner', 'Quillvet Systems', 'High', 'IT lead, Compliance lead', 'Declared', 'as recorded', 'monthly limit']) await expect(card).toContainText(part);
  // A gap is shown as a gap.
  const unowned = cards.locator('[data-use-case="online-translation"]');
  for (const part of ['No owner yet', 'Not yet approved', 'Flagged by 2 rules']) await expect(unowned).toContainText(part);
  // The one linked entry says its link is simulated, and that its cost went over the limit.
  const linked = cards.locator('[data-use-case="client-enquiry-assistant"]');
  await expect(linked).toContainText(/Enforced \(simulated\)/i);
  await expect(linked).toContainText('Over the monthly limit');
  // Filters apply to the cards as they do to the list.
  await page.locator('#uc-risk').selectOption('critical');
  await expect(cards.getByTestId('use-case-card')).toHaveCount(1);
  await page.locator('#uc-risk').selectOption('');
  await expect(cards.getByTestId('use-case-card')).toHaveCount(15);
  // No sideways scrolling.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  // The list is one click away, and the choice outlasts a reload.
  await page.getByRole('button', { name: 'List' }).click();
  await expect(page.getByRole('table', { name: 'Use cases' })).toBeVisible();
  await expect(page.getByTestId('use-case-cards')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('table', { name: 'Use cases' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Cards' }).click();
  await page.reload();
  await expect(page.getByTestId('use-case-cards').getByTestId('use-case-card')).toHaveCount(15);

  // A card opens the use case, whose page opens with the same card beside where it stands.
  await page.getByTestId('use-case-cards').getByRole('link', { name: USE_CASE, exact: true }).click();
  const full = page.getByTestId('use-case-card-full');
  await expect(full.getByTestId('use-case-name')).toHaveText(USE_CASE);
  for (const part of ['Sarah Lindqvist', 'Quillvet Systems', 'IT lead, Compliance lead', 'as recorded']) await expect(full).toContainText(part);
  const stands = page.getByTestId('where-it-stands');
  await expect(stands.getByTestId('lifecycle')).toHaveAttribute('data-state', 'live');
  await expect(stands.getByTestId('use-case-approval')).toHaveText('Approved');
  await expect(stands.getByTestId('pause-use-case')).toBeVisible();
  // What the card shows is not repeated below it; the rest of the entry still is there.
  await expect(page.getByTestId('more-details')).toContainText('Not to be used for');
  await expect(page.getByTestId('more-details')).not.toContainText('What it is for');
});

test('the tour is optional, uses plain words and changes the person looked as only when asked', async ({ page }) => {
  await land(page);
  await page.getByTestId('tour-open').click();
  const tour = page.getByTestId('demo-tour');
  await expect(tour).toContainText('One place for every use of AI');
  await expect(tour).toContainText('made up');
  for (let i = 0; i < 6; i++) {
    await expect(tour).not.toContainText(/\b(manifest|revision|tenant|config\w*|RBAC)\b/i);
    await page.getByTestId('tour-next').click();
  }
  await expect(tour).toContainText('Start fresh whenever you like');
  await expect(tour).toContainText('temporary');
  await expect(tour.getByRole('link', { name: 'Source code' })).toBeVisible();
  await page.getByTestId('tour-skip').click();
  await expect(tour).toHaveCount(0);
  // Reading the tour changed nothing.
  await expect(page.getByTestId('current-user')).toContainText('Helen Marsh');

  // A step's button takes the visitor there, as the person it names.
  await page.getByTestId('tour-open').click();
  // The tour reopens where it was left, on its last step.
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Look as the Finance lead and open Cost and value' }).click();
  await expect(page.getByTestId('current-user')).toContainText('Marcus Oyelaran');
  await expect(page).toHaveURL(/\/cost-and-value$/);
  await expect(page.getByRole('heading', { name: 'Cost and value', level: 1 })).toBeVisible();
});

test('the demo serves the same console build as the product, and nothing in it runs or connects to a tool', async ({ request }) => {
  const demoHtml = await (await request.get('/')).text();
  const localPort = Number(process.env.ACP_E2E_PORT ?? 8788);
  const productHtml = await (await request.get(`http://127.0.0.1:${localPort}/`)).text();
  const assets = (html: string) => [...html.matchAll(/\/?assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g)].map((m) => m[0]).sort();
  expect(assets(demoHtml).length).toBeGreaterThan(0);
  expect(assets(demoHtml)).toEqual(assets(productHtml));
  // The test people of the local server are not reachable from the demo.
  expect((await request.get('/local/users')).status()).toBe(404);
  // No machine API, no simulation and no event feed: nothing accepts a call there.
  for (const path of ['/agent/v1/runs', '/deploy/v1/use-cases/x/releases', '/demo/v1/simulation/tick']) expect([403, 404, 405]).toContain((await request.post(path, { data: {} })).status());
  for (const path of ['/demo/v1/simulation', '/demo/v1/events']) expect((await request.get(path)).status()).toBe(404);
});

test('too many requests during start-up is said as such and retried, not reported as a full demo', async ({ page }) => {
  // The first request is refused the way the per-visitor request allowance refuses it.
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
  await expect(page.getByTestId('current-user')).toContainText('Helen Marsh', { timeout: 15_000 });
  expect(refused).toBeGreaterThan(1);
});
