// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from '@playwright/test';
import { signInAs } from './helpers';

/** Opens "Add agent" and switches from the form to the Agent Card text, for people who paste a card. */
async function openCardText(page: Page) {
  await page.getByRole('button', { name: 'Add agent' }).click();
  await page.getByRole('dialog', { name: 'Add an agent' }).getByRole('button', { name: 'Paste or type an Agent Card instead' }).click();
  const dialog = page.getByRole('dialog', { name: 'Register agent from Agent Card' });
  return { dialog, editor: dialog.getByLabel('Agent Card (Markdown with YAML front matter)') };
}

test('agent owner registers an agent from Markdown', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  const { dialog, editor } = await openCardText(page);
  const md = (await editor.inputValue()).replace('id: my-agent', 'id: e2e-registered').replace('name: My Agent', 'name: E2E Registered Agent');
  await editor.fill(md);
  await dialog.getByRole('button', { name: 'Register draft agent' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'E2E Registered Agent' })).toBeVisible();
  await expect(page).toHaveURL(/\/agents\/e2e-registered(\?tab=permissions)?$/);
  await expect(page.locator('.acp-badge', { hasText: 'draft' }).first()).toBeVisible();
});

test('registering a duplicate agent id is rejected (A05)', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.goto('/agents');
  const { dialog, editor } = await openCardText(page);
  await editor.fill((await editor.inputValue()).replace('id: my-agent', 'id: invoice-review'));
  await dialog.getByRole('button', { name: 'Register draft agent' }).click();
  await expect(dialog.getByRole('alert').first()).toContainText('already exists');
});

test('an agent is added through a form: no YAML, a control type, and its IAM role in plain words', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.goto('/agents');
  await page.getByRole('button', { name: 'Add agent' }).click();
  const form = page.getByTestId('agent-form');
  // Nothing is asked for as YAML, and the form says what it would refuse before the server is asked.
  await expect(form.locator('textarea.acp-textarea:not(.agent-form__text)')).toHaveCount(0);
  await page.getByTestId('save-agent').click();
  await expect(page.getByTestId('agent-form-problems')).toContainText('Give the agent a name.');

  await form.getByLabel('Name', { exact: true }).fill('E2E Form Agent');
  await expect(form.getByLabel('Agent ID')).toHaveValue('e2e-form-agent');
  await form.getByLabel('Business unit').fill('operations');
  await form.getByLabel('Purpose').fill('Check that an agent can be added without writing a card by hand.');
  await form.getByLabel('Business owner').fill('owner');
  await form.getByLabel('Technical owner').fill('techowner');
  // The default is a role managed by ACP, and the form previews what goes into it.
  await expect(form.getByTestId('control-iam-managed')).toBeChecked();
  await form.getByLabel('Models: add').fill('demo-model');
  await form.getByLabel('Models: add').press('Enter');
  await form.getByLabel('Tools: add').fill('fixture-invoices');
  await form.getByLabel('Tools: add').press('Enter');
  await expect(form.getByTestId('role-preview')).toContainText('Call these models, once each is approved in the catalogue and allowed by policy');
  await expect(form.getByTestId('role-preview')).toContainText('/aws/lambda/e2e-form-agent-sbx*');
  await page.getByTestId('save-agent').click();

  // A managed agent lands on its IAM role: what the role allows and can never do, in words.
  await expect(page.getByRole('heading', { level: 1, name: 'E2E Form Agent' })).toBeVisible();
  await expect(page).toHaveURL(/\/agents\/e2e-form-agent\?tab=permissions$/);
  const card = page.getByTestId('agent-card-full');
  await expect(card.getByTestId('agent-control')).toHaveAttribute('data-control', 'managed');
  await expect(card.getByTestId('agent-control')).toContainText('IAM managed by ACP');
  await expect(card.getByTestId('agent-control')).toContainText('Role not yet verified on AWS');
  const sandbox = page.getByTestId('role-sandbox');
  await expect(sandbox).toContainText('Not Created Yet', { ignoreCase: true });
  await expect(sandbox).toContainText('Call Agent Control Plane’s agent API');
  await expect(sandbox).toContainText('Never invoke a model asynchronously');
  await expect(sandbox).toContainText('Only AWS Lambda functions in account');
  // The IAM JSON is there for whoever wants it, and only then.
  await expect(page.getByTestId('role-json-sandbox')).toHaveCount(0);
  await page.getByTestId('show-role-json-sandbox').click();
  await expect(page.getByTestId('role-json-sandbox')).toContainText('"Sid": "DenyAsyncInference"');
  // An agent owner cannot change AWS access, and is told who can.
  await expect(page.getByTestId('role-needs-admin')).toBeVisible();

  // Editing is the same form, filled in. Changing the control type says when it takes effect.
  await page.getByRole('button', { name: 'Edit agent' }).click();
  const edit = page.getByTestId('agent-form');
  await expect(edit.getByLabel('Name', { exact: true })).toHaveValue('E2E Form Agent');
  await expect(edit.getByLabel('Agent ID')).toBeDisabled();
  await edit.getByTestId('control-registered').check();
  await expect(edit.getByTestId('control-change-note')).toBeVisible();
  await expect(edit.getByTestId('role-preview')).toContainText('will not build a role');
  await page.getByTestId('save-agent').click();
  await expect(card.getByTestId('agent-control')).toHaveAttribute('data-control', 'registered');
  await expect(card.getByTestId('agent-control')).toContainText('Registered only');
  await expect(page.getByTestId('role-intro')).toContainText('builds no role for it');
  await expect(page.getByTestId('role-sandbox')).not.toContainText('What it allows');
});

test('the form\'s Agent Card text shows what the form will save, and an existing card can be edited as text', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.goto('/agents');
  await page.getByRole('button', { name: 'Add agent' }).click();
  const form = page.getByTestId('agent-form');
  await form.getByLabel('Name', { exact: true }).fill('E2E Text Agent');
  await form.getByTestId('agent-form-mode').click();
  await expect(page.getByLabel('Agent Card (Markdown with YAML front matter)')).toHaveValue(/id: e2e-text-agent\nname: "E2E Text Agent"/);
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.goto('/agents/invoice-review');
  await page.getByRole('button', { name: 'Edit agent' }).click();
  await page.getByTestId('agent-form-mode').click();
  await expect(page.getByLabel('Agent Card Markdown')).toHaveValue(/kind: AgentCard[\s\S]*id: invoice-review/);
});

test('approver reviews the exact action and approves it', async ({ page }) => {
  await signInAs(page, 'approver');
  // The navigation says how many approvals are waiting before the screen is opened.
  const waiting = page.getByTestId('pending-approvals');
  await expect(waiting).toContainText(/^\d+ \(\d+ waiting\)$/);
  const before = Number.parseInt((await waiting.textContent()) ?? '', 10);
  await page.getByRole('link', { name: 'Approvals' }).click();
  await page.getByRole('link', { name: /simulated-email/ }).first().click();
  const payload = page.getByTestId('approval-payload');
  await expect(payload).toContainText('ap@example.org');
  await expect(payload).toContainText('Invoice inv-1001 exceptions');
  await page.getByLabel('Comment (optional)').fill('E2E approval');
  await page.getByRole('button', { name: 'Approve exact action' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Decision recorded' })).toContainText(/dispatched|approved/);
  // One fewer is waiting, without waiting for the next background refresh.
  if (before > 1) await expect(waiting).toContainText(new RegExp(`^${before - 1} `));
  else await expect(waiting).toHaveCount(0);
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

/** The Markdown source of the enterprise policy: behind "Show policy YAML", then "Edit the source". */
async function openPolicySource(page: Page) {
  await page.getByTestId('show-policy-yaml').click();
  await page.getByTestId('edit-policy-source').click();
  const editor = page.getByLabel('policy.enterprise-baseline.md');
  await expect(editor).toHaveValue(/kind: PolicySet/);
  return editor;
}

test('a policy reads as rules in plain words; its YAML is shown and downloaded only on request', async ({ page }) => {
  await signInAs(page, 'compliance');
  await page.getByRole('link', { name: 'Policies' }).click();
  const rules = page.getByRole('region', { name: 'Rules' });
  await expect(rules.getByRole('heading', { name: 'Using a tool' })).toBeVisible();
  const email = rules.locator('[data-rule="email-approval"]');
  await expect(email).toContainText('Needs approval');
  await expect(email).toContainText('when the tool’s capability is external email');
  await expect(rules).toContainText('Deny wins over Needs approval, which wins over Allow');
  // No YAML until it is asked for.
  await expect(page.getByTestId('policy-yaml')).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await page.getByTestId('show-policy-yaml').click();
  await expect(page.getByTestId('policy-yaml')).toContainText('kind: PolicySet');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download' }).click();
  expect((await download).suggestedFilename()).toBe('policy.enterprise-baseline.md');
});

test('a policy is amended through forms, reviewed with a summary of the changes and published', async ({ page }) => {
  await signInAs(page, 'compliance');
  await page.goto('/policies');
  await page.getByTestId('amend-policy').click();
  await expect(page.getByTestId('policy-change-count')).toContainText('No changes yet');
  await expect(page.getByTestId('review-policy')).toBeDisabled();

  // Add a rule that changes no decision (reads in sandbox are already allowed for approved tools).
  await page.getByTestId('add-rule-tool.invoke').click();
  const form = page.getByTestId('policy-rule-form');
  await form.getByRole('button', { name: 'Allow', exact: true }).click();
  await form.getByRole('button', { name: 'Add a condition' }).click();
  await form.getByLabel('Condition on', { exact: true }).selectOption('capability');
  await form.getByLabel('Tool capability: add a value').selectOption('read_only');
  await form.getByRole('button', { name: 'Add a condition' }).click();
  await form.getByLabel('Condition on', { exact: true }).last().selectOption('stage');
  await form.getByLabel('Stage: add a value').selectOption('sandbox');
  await expect(form.getByTestId('policy-rule-preview')).toContainText('Allow tool calls when the tool’s capability is read-only and the stage is sandbox');
  // A rule name the server would refuse is explained in the form, before anything is sent.
  await form.getByLabel('Rule name').fill('E2E Reads');
  await form.getByRole('button', { name: 'Add rule' }).click();
  await expect(form.getByRole('alert')).toContainText('rule name must start with a letter');
  await form.getByLabel('Rule name').fill('e2e-sandbox-reads');
  await form.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.locator('[data-rule="e2e-sandbox-reads"]')).toContainText('New');
  await expect(page.getByTestId('policy-change-count')).toContainText('1 change not yet saved');

  // Review: a draft is saved and validated, and the change is listed in words.
  await page.getByTestId('review-policy').click();
  const review = page.getByTestId('policy-review');
  await expect(review.getByTestId('policy-changes')).toContainText('Added');
  await expect(review.getByTestId('policy-changes')).toContainText('Allow tool calls when the tool’s capability is read-only and the stage is sandbox');
  await expect(review).toContainText('The draft is valid');
  await expect(page.getByTestId('policy-yaml')).toHaveCount(0);
  await page.getByTestId('publish-policy').click();
  await expect(page.getByRole('status').filter({ hasText: 'Published' })).toContainText('is now in force');
  await expect(page.locator('[data-rule="e2e-sandbox-reads"]')).toBeVisible();

  // The history says what each revision changed, and the audit record carries the same summary.
  await page.getByRole('button', { name: 'What changed' }).first().click();
  await expect(page.getByRole('region', { name: 'Revision history' }).getByTestId('policy-changes')).toContainText('e2e-sandbox-reads');
  await page.goto('/audit');
  await expect(page.getByRole('cell', { name: /Added “e2e-sandbox-reads”: Allow tool calls/ }).first()).toBeVisible();

  // Take the rule out again: the summary says what is removed, and the policy is as it was.
  await page.goto('/policies');
  await page.getByTestId('amend-policy').click();
  await page.getByRole('button', { name: 'Remove e2e-sandbox-reads' }).click();
  await expect(page.locator('[data-rule="e2e-sandbox-reads"]')).toContainText('Removed');
  await page.getByTestId('review-policy').click();
  await expect(page.getByTestId('policy-changes')).toContainText('Removed');
  await page.getByTestId('publish-policy').click();
  await expect(page.getByRole('status').filter({ hasText: 'Published' })).toBeVisible();
  await expect(page.locator('[data-rule="e2e-sandbox-reads"]')).toHaveCount(0);
});

test('a draft from someone who cannot publish waits for an authorised approver', async ({ page }) => {
  // The CTO may write policy drafts but not activate them.
  await signInAs(page, 'cto');
  await page.goto('/policies');
  await page.getByTestId('amend-policy').click();
  await page.getByRole('button', { name: 'Edit email-approval' }).click();
  const form = page.getByTestId('policy-rule-form');
  await expect(form.getByLabel('Rule name')).toHaveAttribute('readonly', '');
  await form.getByLabel('Note (optional)').fill('Outbound email waits for an exact human approval. Reviewed in E2E.');
  await form.getByRole('button', { name: 'Save rule' }).click();
  await expect(page.locator('[data-rule="email-approval"]')).toContainText('Changed');
  await page.getByTestId('review-policy').click();
  await expect(page.getByTestId('policy-changes')).toContainText('Note changed');
  await expect(page.getByTestId('policy-saved-draft')).toContainText('Saved as draft revision');
  await expect(page.getByTestId('publish-policy')).toHaveCount(0);

  // Compliance finds the draft, sees the same summary and publishes it.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signInAs(page, 'compliance');
  await page.goto('/policies');
  await page.getByTestId('review-draft').click();
  const review = page.getByTestId('policy-review');
  await expect(review).toContainText('Draft revision');
  await expect(review.getByTestId('policy-changes')).toContainText('email-approval');
  await page.getByTestId('publish-policy').click();
  await expect(page.getByRole('status').filter({ hasText: 'Published' })).toBeVisible();
  await expect(page.locator('[data-rule="email-approval"]')).toContainText('Reviewed in E2E.');
  await expect(page.getByTestId('review-draft')).toHaveCount(0);
});

test('invalid policy Markdown shows field-path errors and cannot be activated (A15)', async ({ page }) => {
  await signInAs(page, 'compliance');
  await page.getByRole('link', { name: 'Policies' }).click();
  const editor = await openPolicySource(page);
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
  const editor = await openPolicySource(page);
  const original = await editor.inputValue();
  await editor.fill(original.replace('# Enterprise baseline', '# Enterprise baseline\n\nReviewed in E2E.'));
  await page.getByRole('button', { name: /Upload draft/ }).click();
  await expect(page.getByRole('region', { name: 'Validation report' })).toContainText('valid');
  await expect(page.locator('.acp-diff .add').first()).toContainText('Reviewed in E2E.');
  await page.getByTestId('activate-config').click();
  await expect(page.getByRole('status').filter({ hasText: 'Activated revision' })).toBeVisible();
});
