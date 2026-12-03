// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { signInAs } from './helpers';

test('agent owner registers an agent from Markdown', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await page.getByRole('button', { name: 'Register agent' }).click();
  const dialog = page.getByRole('dialog', { name: 'Register agent from Agent Card' });
  const editor = dialog.getByLabel('Agent Card (Markdown with YAML front matter)');
  const md = (await editor.inputValue()).replace('id: my-agent', 'id: e2e-registered').replace('name: My Agent', 'name: E2E Registered Agent');
  await editor.fill(md);
  await dialog.getByRole('button', { name: 'Register draft agent' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'E2E Registered Agent' })).toBeVisible();
  await expect(page).toHaveURL(/\/agents\/e2e-registered$/);
  await expect(page.locator('.acp-badge', { hasText: 'draft' }).first()).toBeVisible();
});

test('registering a duplicate agent id is rejected (A05)', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.goto('/agents');
  await page.getByRole('button', { name: 'Register agent' }).click();
  const dialog = page.getByRole('dialog');
  const editor = dialog.getByLabel('Agent Card (Markdown with YAML front matter)');
  await editor.fill((await editor.inputValue()).replace('id: my-agent', 'id: invoice-review'));
  await dialog.getByRole('button', { name: 'Register draft agent' }).click();
  await expect(dialog.getByRole('alert').first()).toContainText('already exists');
});

test('approver reviews the exact action and approves it', async ({ page }) => {
  await signInAs(page, 'approver');
  await page.getByRole('link', { name: 'Approvals' }).click();
  await page.getByRole('link', { name: /simulated-email/ }).first().click();
  const payload = page.getByTestId('approval-payload');
  await expect(payload).toContainText('ap@example.org');
  await expect(payload).toContainText('Invoice inv-1001 exceptions');
  await page.getByLabel('Comment (optional)').fill('E2E approval');
  await page.getByRole('button', { name: 'Approve exact action' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Decision recorded' })).toContainText(/dispatched|approved/);
});

test('compliance users can decide approvals (compliance is bound to the approver role by default)', async ({ page }) => {
  await signInAs(page, 'compliance');
  await page.goto('/approvals');
  const link = page.getByRole('link', { name: /simulated-email/ }).first();
  await link.click();
  await expect(page.getByRole('button', { name: 'Approve exact action' })).toHaveCount(1);
});

test('CEO has no approval decision rights', async ({ page }) => {
  await signInAs(page, 'ceo');
  await page.goto('/approvals');
  await expect(page.getByRole('button', { name: 'Approve exact action' })).toHaveCount(0);
});

test('suspending an agent explains in-flight limitations (A29/A40)', async ({ page }) => {
  await signInAs(page, 'cto');
  await page.goto('/agents/ops-triage');
  await page.getByRole('button', { name: 'Suspend', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('cannot terminate external runtimes');
  await expect(dialog.getByRole('button', { name: 'Suspend now' })).toBeDisabled();
  await dialog.getByLabel('Reason (required)').fill('E2E emergency stop');
  await dialog.getByRole('button', { name: 'Suspend now' }).click();
  await expect(page.getByTestId('suspension-notice')).toContainText('Actions already dispatched to external systems may still complete');
  await expect(page.getByTestId('agent-card-full').getByTestId('agent-status')).toContainText('suspended');
  await expect(page.getByRole('button', { name: 'Resume (revalidate)' })).toBeVisible();
});

test('invalid policy Markdown shows field-path errors and cannot be activated (A15)', async ({ page }) => {
  await signInAs(page, 'compliance');
  await page.getByRole('link', { name: 'Policies' }).click();
  const editor = page.getByLabel('policy.enterprise-baseline.md');
  await expect(editor).toHaveValue(/kind: PolicySet/);
  const original = await editor.inputValue();
  // Unknown match operator: no arbitrary expressions or regex.
  await editor.fill(original.replace('registered: false', 'registered: {regex: ".*"}'));
  await page.getByRole('button', { name: /Upload draft/ }).click();
  const issues = page.getByTestId('validation-issues');
  await expect(issues).toBeVisible();
  await expect(issues).toContainText('/rules/0/match/registered');
  await expect(issues).toContainText('unknown field "regex"');
  await expect(page.getByTestId('activate-config')).toHaveCount(0);
  // Unknown top-level field.
  await editor.fill(original.replace('id: enterprise-baseline', 'id: enterprise-baseline\nsurprise: true'));
  await page.getByRole('button', { name: /Upload draft/ }).click();
  await expect(page.getByTestId('validation-issues')).toContainText('unknown field "surprise"');
  await expect(page.getByText('The document was not stored and cannot be activated.')).toBeVisible();
  await expect(page.getByTestId('activate-config')).toHaveCount(0);
  // Duplicate keys are rejected by the safe parser.
  await editor.fill(original.replace('kind: PolicySet', 'kind: PolicySet\nkind: PolicySet'));
  await page.getByRole('button', { name: 'Check syntax' }).click();
  await expect(page.getByTestId('validation-issues')).toContainText(/YAML/);
  await expect(page.getByTestId('activate-config')).toHaveCount(0);
});

test('valid policy change can be drafted, validated with diff and activated', async ({ page }) => {
  await signInAs(page, 'compliance');
  await page.goto('/policies');
  const editor = page.getByLabel('policy.enterprise-baseline.md');
  await expect(editor).toHaveValue(/kind: PolicySet/);
  const original = await editor.inputValue();
  await editor.fill(original.replace('# Enterprise baseline', '# Enterprise baseline\n\nReviewed in E2E.'));
  await page.getByRole('button', { name: /Upload draft/ }).click();
  await expect(page.getByRole('region', { name: 'Validation report' })).toContainText('valid');
  await expect(page.locator('.acp-diff .add').first()).toContainText('Reviewed in E2E.');
  await page.getByTestId('activate-config').click();
  await expect(page.getByRole('status').filter({ hasText: 'Activated revision' })).toBeVisible();
});
