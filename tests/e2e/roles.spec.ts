// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { navLabels, signInAs } from './helpers';

test('local identity picker is labelled as not authentication', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Local demo identity — not authentication.')).toBeVisible();
});

test('demo banner is visible in demo mode', async ({ page }) => {
  await signInAs(page, 'ceo');
  await expect(page.getByTestId('demo-banner')).toBeVisible();
});

const EXPECTED: Record<string, { nav: string[]; hidden: string[]; dashboard: string; widget: string }> = {
  ceo: { nav: ['Overview', 'Agents'], hidden: ['Finance', 'Policies', 'Approvals', 'Settings', 'Audit'], dashboard: 'CEO dashboard', widget: 'Registered agents' },
  cfo: { nav: ['Overview', 'Agents', 'Models & Tools', 'Policies', 'Finance'], hidden: ['Approvals', 'Settings', 'Audit'], dashboard: 'CFO dashboard', widget: 'Model inference spend (estimate)' },
  cto: { nav: ['Overview', 'Agents', 'Sandbox & Releases', 'Models & Tools', 'Policies', 'Audit'], hidden: ['Finance', 'Settings'], dashboard: 'CTO dashboard', widget: 'Technical success rate' },
  compliance: { nav: ['Overview', 'Agents', 'Approvals', 'Models & Tools', 'Policies', 'Audit'], hidden: ['Finance', 'Settings'], dashboard: 'Compliance dashboard', widget: 'Managed coverage of registered agents' },
};

for (const [role, exp] of Object.entries(EXPECTED)) {
  test(`${role} sees role-appropriate navigation and dashboard (A04)`, async ({ page }) => {
    await signInAs(page, role);
    const nav = await navLabels(page);
    for (const n of exp.nav) expect(nav).toContain(n);
    for (const n of exp.hidden) expect(nav).not.toContain(n);
    await expect(page.getByRole('tab', { name: exp.dashboard })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(exp.widget, { exact: true }).first()).toBeVisible();
    // Only this role's dashboard tab is offered.
    await expect(page.getByRole('tab')).toHaveCount(1);
  });
}

test('CEO cannot reach finance actions in the UI or the API (A04)', async ({ page, request }) => {
  await signInAs(page, 'ceo');
  await page.goto('/finance');
  await expect(page.getByRole('button', { name: 'Review' })).toHaveCount(0);
  const nav = await navLabels(page);
  expect(nav).not.toContain('Finance');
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
