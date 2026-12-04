// SPDX-License-Identifier: Apache-2.0
// The register's working flows against the local demo server: add an entry, activate it, record a suspension,
// resume, retire, claim and validate a benefit. The server keeps its state between tests, so each test uses
// its own entry (or leaves the seeded ones as it found them).
import { expect, test, type Page } from '@playwright/test';
import { SUSPENSION_NOTICE, agentStatus, signInAs } from './helpers';

/** Opens "Add agent" and switches from the form to the Agent Card text, for people who paste a card. */
async function openCardText(page: Page) {
  await page.getByRole('button', { name: 'Add agent' }).click();
  await page.getByRole('dialog', { name: 'Add an agent' }).getByRole('button', { name: 'Paste or type an Agent Card instead' }).click();
  const dialog = page.getByRole('dialog', { name: 'Register agent from Agent Card' });
  return { dialog, editor: dialog.getByLabel('Agent Card (Markdown with YAML front matter)') };
}

async function registerFromCard(page: Page, edit: (markdown: string) => string) {
  await page.goto('/agents');
  const { dialog, editor } = await openCardText(page);
  await editor.fill(edit(await editor.inputValue()));
  await dialog.getByRole('button', { name: 'Register draft agent' }).click();
  return dialog;
}

test('agent owner registers an agent from an Agent Card', async ({ page }) => {
  await signInAs(page, 'owner');
  await registerFromCard(page, (md) => md.replace('id: my-agent', 'id: e2e-registered').replace('name: My Agent', 'name: E2E Registered Agent'));
  await expect(page.getByRole('heading', { level: 1, name: 'E2E Registered Agent' })).toBeVisible();
  await expect(page).toHaveURL(/\/agents\/e2e-registered$/);
  await expect(agentStatus(page)).toContainText(/draft/i);
});

test('registering a duplicate agent id is rejected (A05)', async ({ page }) => {
  await signInAs(page, 'owner');
  const dialog = await registerFromCard(page, (md) => md.replace('id: my-agent', 'id: invoice-review'));
  await expect(dialog.getByRole('alert').first()).toContainText('already exists');
});

test('an agent is added through a form, activated, suspended with the server’s own notice, and resumed', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.goto('/agents');
  await page.getByRole('button', { name: 'Add agent' }).click();
  const form = page.getByTestId('agent-form');
  // Nothing is asked for as YAML, and the form says what it would refuse before the server is asked.
  await expect(form.locator('textarea.acp-textarea:not(.agent-form__text)')).toHaveCount(0);
  await page.getByTestId('save-agent').click();
  await expect(page.getByTestId('agent-form-problems')).toContainText('Give the agent a name.');
  // The form says what saving does and does not do.
  await expect(form).toContainText('it does not run it and is not connected to it');

  await form.getByLabel('Name', { exact: true }).fill('E2E Form Agent');
  await expect(form.getByLabel('Agent ID')).toHaveValue('e2e-form-agent');
  await form.getByLabel('Business unit').fill('operations');
  await form.getByLabel('Purpose').fill('Check that an agent can be added without writing a card by hand.');
  await form.getByLabel('Business owner').fill('owner');
  await form.getByLabel('Technical owner').fill('techowner');
  await form.getByLabel('Models: add').fill('demo-model');
  await form.getByLabel('Models: add').press('Enter');
  await page.getByTestId('save-agent').click();

  // The new entry is a draft, labelled Declared with what that means.
  await expect(page).toHaveURL(/\/agents\/e2e-form-agent$/);
  await expect(agentStatus(page)).toContainText(/draft/i);
  const card = page.getByTestId('agent-card-full');
  await expect(card.getByTestId('agent-coverage')).toHaveText('Declared');
  await expect(page.getByTestId('coverage-explanation')).toHaveText(
    'These details are as entered by the owner. Agent Control Plane is not connected to this tool: it does not see what the tool does and cannot switch it on or off.',
  );
  await expect(page.getByTestId('last-activity')).toHaveText('None recorded');

  // Its owner activates it: a recorded decision.
  await card.getByRole('button', { name: 'Activate' }).click();
  await expect(agentStatus(page)).toContainText(/active/i);
  await expect(page.getByTestId('agent-message')).toHaveText('Recorded as active.');
  await expect(card.getByRole('button', { name: 'Activate' })).toHaveCount(0);
  // An owner cannot suspend.
  await expect(card.getByRole('button', { name: 'Suspend', exact: true })).toHaveCount(0);

  // The CTO records a suspension. The dialog says beforehand that the tool is not switched off...
  await signInAs(page, 'cto');
  await page.goto('/agents/e2e-form-agent');
  await card.getByRole('button', { name: 'Suspend', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Suspend E2E Form Agent?' });
  await expect(dialog.getByTestId('suspend-warning')).toContainText('It does not switch the tool off');
  await expect(dialog.getByRole('button', { name: 'Record suspension' })).toBeDisabled();
  await dialog.getByLabel('Reason (required)').fill('E2E: supplier under review');
  await dialog.getByRole('button', { name: 'Record suspension' }).click();
  // ...and afterwards the server's notice is shown word for word.
  await expect(page.getByTestId('suspension-notice')).toHaveText(SUSPENSION_NOTICE);
  await expect(agentStatus(page)).toContainText(/suspended/i);
  await expect(card).toContainText('Suspended: E2E: supplier under review');

  await card.getByRole('button', { name: 'Resume' }).click();
  await expect(agentStatus(page)).toContainText(/active/i);
  await expect(page.getByTestId('suspension-notice')).toHaveCount(0);

  // Each step is in the entry's audit trail.
  await page.getByRole('tab', { name: 'Audit' }).click();
  for (const action of ['agent.register', 'agent.activate', 'agent.suspend', 'agent.resume']) await expect(page.getByRole('cell', { name: action, exact: true })).toBeVisible();
});

test('a draft without a business owner cannot be activated until one is named', async ({ page }) => {
  await signInAs(page, 'cto');
  await registerFromCard(page, (md) => md.replace('id: my-agent', 'id: e2e-no-owner').replace('name: My Agent', 'name: E2E No Owner').replace('businessOwnerUserId: owner\n', ''));
  await expect(page).toHaveURL(/\/agents\/e2e-no-owner$/);
  const card = page.getByTestId('agent-card-full');
  await expect(card.getByRole('button', { name: 'Activate' })).toBeDisabled();
  await expect(card).toContainText('Name a business owner before activating.');

  await card.getByRole('button', { name: 'Edit' }).click();
  await page.getByTestId('agent-form').getByLabel('Business owner').fill('owner');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByTestId('agent-message')).toHaveText('Changes saved.');
  await expect(card.getByRole('button', { name: 'Activate' })).toBeEnabled();
});

test('the form’s Agent Card text shows what the form will save, and an existing card can be edited as text', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.goto('/agents');
  await page.getByRole('button', { name: 'Add agent' }).click();
  const form = page.getByTestId('agent-form');
  await form.getByLabel('Name', { exact: true }).fill('E2E Text Agent');
  await form.getByTestId('agent-form-mode').click();
  const editor = page.getByLabel('Agent Card (Markdown with YAML front matter)');
  await expect(editor).toHaveValue(/id: e2e-text-agent\nname: "E2E Text Agent"/);
  // The card no longer carries anything about where a tool runs or what it may reach.
  await expect(editor).not.toHaveValue(/runtime|accessProfile|toolRefs|permissionsRef|evaluationRef/);
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.goto('/agents/invoice-review');
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByTestId('agent-form-mode').click();
  await expect(page.getByLabel('Agent Card Markdown')).toHaveValue(/kind: AgentCard[\s\S]*id: invoice-review/);
});

test('retiring an entry keeps it in the register and says the tool itself is untouched', async ({ page }) => {
  await signInAs(page, 'cto');
  await registerFromCard(page, (md) => md.replace('id: my-agent', 'id: e2e-retired').replace('name: My Agent', 'name: E2E Retired Agent'));
  const card = page.getByTestId('agent-card-full');
  await card.getByRole('button', { name: 'Retire' }).click();
  const dialog = page.getByRole('dialog', { name: 'Retire E2E Retired Agent?' });
  await expect(dialog).toContainText('This does not remove or switch off the tool itself');
  await dialog.getByRole('button', { name: 'Record as retired' }).click();
  await expect(agentStatus(page)).toContainText(/retired/i);
  for (const name of ['Activate', 'Suspend', 'Retire', 'Edit']) await expect(card.getByRole('button', { name, exact: true })).toHaveCount(0);
  await page.goto('/agents?state=retired');
  await expect(page.getByTestId('agent-card').filter({ hasText: 'E2E Retired Agent' })).toBeVisible();
});

test('an owner claims a benefit and it counts only after the CFO validates it', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.goto('/agents/invoice-review?tab=benefits');
  await page.getByLabel('Period start').fill('2026-11-01');
  await page.getByLabel('Period end').fill('2026-11-30');
  await page.getByLabel('Quantity').fill('20');
  await page.getByLabel('Unit', { exact: true }).fill('invoices');
  await page.getByLabel('Unit value (USD)').fill('3');
  await page.getByLabel('Reference').fill('e2e-ben-001');
  await page.getByLabel('Evidence').fill('E2E evidence: twenty invoices reviewed.');
  await page.getByLabel('Assumptions').fill('E2E assumption: 3 USD per invoice.');
  await page.getByRole('button', { name: 'Submit claim' }).click();
  await expect(page.getByText('Benefit claim submitted for Finance to review')).toBeVisible();
  const claimed = page.getByRole('row').filter({ hasText: 'e2e-ben-001' });
  await expect(claimed).toContainText(/claimed/i);
  await expect(claimed).toContainText('$60.00');

  await signInAs(page, 'cfo');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Finance' }).click();
  const row = page.getByRole('row').filter({ hasText: 'E2E evidence: twenty invoices reviewed.' });
  await row.getByRole('button', { name: 'Review' }).click();
  await row.getByRole('button', { name: 'Validate' }).click();
  await expect(row).toHaveCount(0);
  await page.getByLabel('State').selectOption('validated');
  await expect(page.getByRole('row').filter({ hasText: 'E2E evidence: twenty invoices reviewed.' })).toContainText('Validated by cfo');
});

test('the CEO can read an entry and change nothing', async ({ page }) => {
  await signInAs(page, 'ceo');
  await page.goto('/agents/invoice-review');
  const card = page.getByTestId('agent-card-full');
  await expect(card.getByRole('heading', { level: 1, name: 'Invoice Review Agent' })).toBeVisible();
  for (const name of ['Activate', 'Suspend', 'Resume', 'Retire', 'Edit']) await expect(card.getByRole('button', { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Audit' })).toHaveCount(0);
  await expect(page.getByTestId('last-activity')).not.toHaveText('None recorded');
  await page.goto('/agents');
  await expect(page.getByRole('button', { name: 'Add agent' })).toHaveCount(0);
});

test('the audit screen lists what people did, with the settings revision each happened under', async ({ page }) => {
  await signInAs(page, 'cto');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Audit' }).click();
  await expect(page.getByRole('columnheader', { name: 'Config revision' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Policy/ })).toHaveCount(0);
  await page.getByLabel('Action').fill('agent.suspend');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  const row = page.getByRole('row').filter({ hasText: 'E2E: supplier under review' });
  await expect(row).toContainText('agent.suspend');
  await expect(row).toContainText('E2E Form Agent');
});
