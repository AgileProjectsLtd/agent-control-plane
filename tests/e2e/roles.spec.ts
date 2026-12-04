// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { navLabels, signInAs } from './helpers';

test('local identity picker is labelled as not authentication', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Local demo identity — not authentication.')).toBeVisible();
});

test('demo banner is visible in demo mode, and the top bar makes no claim about inference or approvals', async ({ page }) => {
  await signInAs(page, 'ceo');
  await expect(page.getByTestId('demo-banner')).toContainText('synthetic examples');
  await expect(page.getByText(/Inference:/)).toHaveCount(0);
  await expect(page.getByTestId('pending-approvals')).toHaveCount(0);
});

const EXPECTED: Record<string, { nav: string[]; dashboard: string; widget: string }> = {
  ceo: { nav: ['Overview', 'Agents'], dashboard: 'CEO dashboard', widget: 'Registered agents' },
  cfo: { nav: ['Overview', 'Agents', 'Finance'], dashboard: 'CFO dashboard', widget: 'AI running cost (recorded)' },
  cto: { nav: ['Overview', 'Agents', 'Audit'], dashboard: 'CTO dashboard', widget: 'Technical success rate' },
  compliance: { nav: ['Overview', 'Agents', 'Audit'], dashboard: 'Compliance dashboard', widget: 'Connected coverage of registered agents' },
};

for (const [role, exp] of Object.entries(EXPECTED)) {
  test(`${role} sees role-appropriate navigation and dashboard (A04)`, async ({ page }) => {
    await signInAs(page, role);
    expect(await navLabels(page)).toEqual(exp.nav);
    await expect(page.getByRole('tab', { name: exp.dashboard })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(exp.widget, { exact: true }).first()).toBeVisible();
    // Only this role's dashboard tab is offered.
    await expect(page.getByRole('tab')).toHaveCount(1);
    // Every dashboard says where its figures come from.
    await expect(page.getByTestId('dashboard-notes')).toContainText('as entered or imported, not read from a provider');
  });
}

test('the administrator has settings and audit but no dashboard', async ({ page }) => {
  await signInAs(page, 'admin');
  expect(await navLabels(page)).toEqual(['Overview', 'Agents', 'Audit', 'Settings']);
  await expect(page.getByText('No dashboard assigned')).toBeVisible();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: /Setup steps/ })).toBeVisible();
  await expect(page.getByText('Confirm your organisation')).toBeVisible();
  await expect(page.getByRole('cell', { name: /ceo@example\.org/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Installation health/ })).toBeVisible();
});

test('screens of removed features no longer exist', async ({ page }) => {
  await signInAs(page, 'cto');
  for (const path of ['/policies', '/approvals', '/releases', '/models', '/runs/run_1']) {
    await page.goto(path);
    await expect(page.getByText('Page not found.')).toBeVisible();
  }
});

test('CEO cannot reach finance actions in the UI or the API (A04)', async ({ page, request }) => {
  await signInAs(page, 'ceo');
  await page.goto('/finance');
  await expect(page.getByRole('button', { name: 'Review' })).toHaveCount(0);
  expect(await navLabels(page)).not.toContain('Finance');
  const api = await request.get('/api/v1/benefits', { headers: { 'x-acp-dev-user': 'ceo' } });
  expect(api.status()).toBe(403);
  const dash = await request.get('/api/v1/dashboards/cfo', { headers: { 'x-acp-dev-user': 'ceo' } });
  expect(dash.status()).toBe(403);
});

test('CFO dashboard shows N/A rather than zero for unknown ROI', async ({ page }) => {
  await signInAs(page, 'cfo');
  const roi = page.locator('.acp-kpi', { hasText: 'Operating ROI' });
  await expect(roi).toContainText('N/A');
});
