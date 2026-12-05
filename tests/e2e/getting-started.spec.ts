// SPDX-License-Identifier: Apache-2.0
// One story on the local server, told in order: a first person sets up their organisation, records a use
// of AI, takes it through approval with a colleague they invite, records what it cost and changes a rule.
// The tests share the server's state, so they run in this order and stop at the first failure.
import { expect, test, type Page } from '@playwright/test';
import { PAUSE_NOTICE, PEOPLE, navLabels, open, openUseCase, signInAs, thisMonth } from './helpers';

const ORGANISATION = 'Northfield Trading Company';
const USE_CASE = 'Return-to-work letter drafting';
const USE_CASE_ID = 'return-to-work-letter-drafting';
const SELF_APPROVAL_RULE = 'Nobody approves their own request';

test.describe.configure({ mode: 'serial' });

const state = (page: Page) => page.getByTestId('use-case-state');
const primary = (page: Page) => page.getByTestId('primary-action');

test('a first person sets up their organisation and records its first use case', async ({ page }) => {
  await signInAs(page, 'alex', PEOPLE.alex);
  // Alex belongs to nothing yet: the welcome page offers to set an organisation up.
  await expect(page.getByTestId('welcome')).toBeVisible();
  await page.getByLabel('Name of your organisation').fill(ORGANISATION);
  await page.getByLabel('Currency you keep costs in').selectOption('NZD');
  await page.getByTestId('create-workspace').click();

  // Straight in, holding every role but owner until colleagues are invited.
  await expect(page.getByTestId('workspace-name')).toHaveText(ORGANISATION);
  await expect(page.getByTestId('current-user')).toContainText(PEOPLE.alex);
  expect(await navLabels(page)).toEqual(['Overview', 'Use cases', 'Approvals', 'AWS agents', 'Cost and value', 'Rules', 'Audit', 'People', 'Settings']);
  const checklist = page.getByTestId('setup-checklist');
  await expect(checklist).toBeVisible();
  await expect(page.getByTestId('setup-first-use-case')).toHaveAttribute('data-done', 'false');

  // The checklist leads to the form.
  await page.getByTestId('setup-first-use-case').getByRole('link', { name: 'Add a use case' }).click();
  await expect(page.getByTestId('use-case-form')).toBeVisible();
  // Saving an empty form says what is missing, in words, next to each box.
  await page.getByTestId('save-use-case').click();
  await expect(page.getByText('Give the use case a name.')).toBeVisible();
  await expect(page.getByText('Say in a sentence or two what it is for.')).toBeVisible();

  await page.getByTestId('stage-idea').check();
  await page.getByLabel('Name', { exact: true }).fill(USE_CASE);
  await page.getByTestId('type-assistant').check();
  await page.getByLabel('Who provides it?').fill('Microsoft');
  await page.getByLabel('Which product?').fill('Microsoft 365 Copilot');
  await page.getByLabel('Who owns it?').fill('Alex Morgan');
  await page.getByTestId('owner-is-me').click();
  await expect(page.getByLabel('Owner’s email address')).toHaveValue(PEOPLE.alex);
  await page.getByLabel('What is it for?').fill('Drafts return-to-work letters from the case notes for a manager to check and sign.');
  await page.getByTestId('data-health').check();
  await page.getByTestId('risk-medium').check();
  await page.getByTestId('save-use-case').click();

  await expect(page).toHaveURL(new RegExp(`/use-cases/${USE_CASE_ID}$`));
  await expect(page.getByTestId('use-case-name')).toHaveText(USE_CASE);
  await expect(state(page)).toHaveText('Idea');
  // Honest about what the register knows: it is what its owner declared, nothing is measured.
  await expect(page.getByTestId('use-case-page')).toContainText('Declared');
  await expect(primary(page)).toHaveAttribute('data-action', 'assess');

  await open(page, 'Overview');
  await expect(page.getByTestId('setup-first-use-case')).toHaveAttribute('data-done', 'true');
});

test('the idea is assessed and put up for approval; signing off your own request is refused and the message names the rule', async ({ page }) => {
  await signInAs(page, 'alex', PEOPLE.alex);
  await openUseCase(page, USE_CASE);
  await primary(page).click();
  await expect(state(page)).toHaveText('Assessed');

  await expect(primary(page)).toHaveAttribute('data-action', 'ask-approval');
  await primary(page).click();
  await page.getByTestId('ask-comment').fill('Ready for the teams to try from next month.');
  await page.getByTestId('ask-confirm').click();
  await expect(page.getByTestId('use-case-approval')).toContainText('Awaiting approval');
  // Health information: the IT lead and the Compliance lead both have to sign.
  const request = page.getByTestId(`approval-${USE_CASE_ID}`);
  await expect(request.getByTestId('signoff-cto')).toHaveAttribute('data-decision', 'waiting');
  await expect(request.getByTestId('signoff-compliance')).toHaveAttribute('data-decision', 'waiting');
  await expect(page.getByTestId('nothing-to-do')).toHaveText('Waiting for the sign-offs below.');

  // Alex holds both roles but asked for the approval: the register refuses, and says which rule.
  await request.getByTestId('sign-off').click();
  await page.getByTestId('decision-confirm').click();
  const rule = request.getByTestId('blocking-rule');
  await expect(rule).toContainText(SELF_APPROVAL_RULE);
  await expect(request).toHaveAttribute('data-state', 'pending');
  await rule.getByRole('link').click();
  await expect(page).toHaveURL(/\/rules#rule-/);
  await expect(page.getByRole('heading', { name: SELF_APPROVAL_RULE })).toBeVisible();
});

test('a colleague is invited, accepts as themselves, signs off, and the use case goes live', async ({ page }) => {
  await signInAs(page, 'alex', PEOPLE.alex);
  await open(page, 'People');
  await page.getByLabel('Their email address').fill(PEOPLE.sam);
  await page.getByTestId('invite-role-owner').uncheck();
  await page.getByTestId('invite-role-cto').check();
  await page.getByTestId('invite-role-compliance').check();
  await page.getByTestId('send-invitation').click();
  await expect(page.getByTestId('invited')).toBeVisible();
  await expect(page.getByTestId(`invitation-${PEOPLE.sam}`)).toBeVisible();
  // The local test server emails nobody, and says so (an installation emails a temporary password: installation.spec.ts).
  await expect(page.getByTestId('no-email-sent')).toBeVisible();
  await expect(page.getByTestId('invited')).toContainText('no email goes out');

  // Sam finds the invitation waiting, with the organisation's name and the roles offered.
  await signInAs(page, 'sam', PEOPLE.sam);
  const waiting = page.getByTestId('waiting-invitations');
  await expect(waiting).toContainText(ORGANISATION);
  await expect(waiting).toContainText('IT lead');
  await page.getByTestId(`accept-${ORGANISATION}`).click();
  await expect(page.getByTestId('workspace-name')).toHaveText(ORGANISATION);
  await expect(page.getByTestId('current-user')).toContainText('IT lead');
  // Not an administrator: Settings is not offered.
  expect(await navLabels(page)).toEqual(['Overview', 'Use cases', 'Approvals', 'AWS agents', 'Cost and value', 'Rules', 'Audit', 'People']);

  // The request is waiting for Sam, who signs for both roles at once.
  await open(page, 'Approvals');
  const request = page.getByTestId('approvals-mine').getByTestId(`approval-${USE_CASE_ID}`);
  await request.getByTestId('sign-off').click();
  await page.getByTestId('decision-comment').fill('Checked with the records team.');
  await page.getByTestId('decision-confirm').click();
  const decided = page.getByTestId('approvals-decided').getByTestId(`approval-${USE_CASE_ID}`);
  await expect(decided).toHaveAttribute('data-state', 'approved');
  await expect(decided.getByTestId('signoff-cto')).toHaveAttribute('data-decision', 'approve');
  await expect(decided.getByTestId('signoff-compliance')).toHaveAttribute('data-decision', 'approve');

  // Back as Alex, its owner: approved, and the next step is to mark it live.
  await signInAs(page, 'alex', PEOPLE.alex);
  await openUseCase(page, USE_CASE);
  await expect(state(page)).toHaveText('Approved');
  await expect(primary(page)).toHaveAttribute('data-action', 'go-live');
  await primary(page).click();
  await expect(state(page)).toHaveText('Live');
  await expect(page.getByTestId('nothing-to-do')).toBeVisible();
  // History tells the story in order, by name.
  await page.getByRole('tab', { name: 'History' }).click();
  for (const entry of ['Use case added', 'Use case assessed', 'Use case marked live']) await expect(page.getByText(entry).first()).toBeVisible();
});

test('a month’s cost is recorded and shows on the Finance view', async ({ page }) => {
  await signInAs(page, 'alex', PEOPLE.alex);
  await openUseCase(page, USE_CASE);
  await page.getByRole('tab', { name: 'Cost and usage' }).click();
  const form = page.getByTestId('record-month');
  await form.getByLabel('Month').selectOption(thisMonth());
  await form.getByLabel('Times used').fill('420');
  await form.getByLabel('People using it').fill('38');
  await form.getByLabel(/^Cost/).fill('1,250.50');
  await form.getByLabel(/Where the figures came from/).fill('Microsoft invoice 1042');
  await page.getByTestId('save-month').click();
  await expect(page.getByTestId('month-saved')).toBeVisible();
  await expect(page.getByTestId('use-case-page')).toContainText('NZ$1,250.50');

  // Finance sees it against the budget, in the organisation's currency.
  await open(page, 'Cost and value');
  await expect(page.getByTestId(`spent-${USE_CASE_ID}`)).toContainText('NZ$1,250.50');
  await open(page, 'Overview');
  await page.getByRole('tab', { name: 'Finance' }).click();
  await expect(page.getByTestId('dashboard-question')).toBeVisible();
  await expect(page.getByRole('main')).toContainText('NZ$1,250.50');
});

test('a rule is switched off, and the register says what that changes', async ({ page }) => {
  await signInAs(page, 'alex', PEOPLE.alex);
  await open(page, 'Rules');
  const rule = page.getByTestId('rule-independent_approval');
  await expect(rule).toHaveAttribute('data-enabled', 'true');
  const toggle = page.getByTestId('rule-switch-independent_approval');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(rule).toHaveAttribute('data-enabled', 'false');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('rule-saved')).toContainText(SELF_APPROVAL_RULE);
  // It stays off after a reload, and the change is in the audit record.
  await page.reload();
  await expect(page.getByTestId('rule-independent_approval')).toHaveAttribute('data-enabled', 'false');
  await open(page, 'Audit');
  await expect(page.getByRole('main')).toContainText('Rules changed');

  // With the rule off, Alex may sign off a request of their own: the refusal really came from the rule.
  await openUseCase(page, USE_CASE);
  await page.getByTestId('edit-use-case').click();
  await page.getByLabel('What should it not be used for?').fill('Never for coroner’s cases.');
  await page.getByTestId('risk-high').check();
  await page.getByTestId('save-use-case').click();
  await expect(page.getByTestId('use-case-name')).toHaveText(USE_CASE);
  // The entry was changed to a higher risk than was approved, so the approval no longer covers it.
  await expect(page.getByTestId('use-case-approval')).toHaveText('Needs approving again');
  await expect(primary(page)).toHaveAttribute('data-action', 'ask-approval');
  await primary(page).click();
  await page.getByTestId('ask-confirm').click();
  const request = page.getByTestId(`approval-${USE_CASE_ID}`).first();
  await request.getByTestId('sign-off').click();
  await page.getByTestId('decision-confirm').click();
  await expect(page.getByTestId('use-case-approval')).toContainText('Approved');
  await expect(page.getByTestId('blocking-rule')).toHaveCount(0);
});

test('pausing records the pause and says plainly that the tool itself has not been switched off', async ({ page }) => {
  await signInAs(page, 'sam', PEOPLE.sam);
  await openUseCase(page, USE_CASE);
  await page.getByTestId('pause-use-case').click();
  await page.getByTestId('pause-reason').fill('Supplier reported a fault in the summaries.');
  await page.getByTestId('pause-confirm').click();
  await expect(state(page)).toHaveText('Paused');
  await expect(page.getByTestId('pause-notice')).toContainText(PAUSE_NOTICE);
  // This server has no connection to AWS agents, and the page for them says so instead of showing an empty list.
  await open(page, 'AWS agents');
  await expect(page.getByTestId('aws-off')).toContainText('every use case stays “Declared” and pausing one is a record only');
  await expect(page.getByTestId('aws-refresh')).toHaveCount(0);
  await openUseCase(page, USE_CASE);
  await expect(primary(page)).toHaveAttribute('data-action', 'resume');
  await primary(page).click();
  await expect(state(page)).toHaveText('Live');
});

test('someone whose address is not confirmed cannot set up an organisation, and is told why', async ({ page }) => {
  // Until the address is confirmed the sign-in service does not vouch for it, so the page shows the sign-in name only.
  await signInAs(page, 'casey', 'casey');
  await expect(page.getByTestId('welcome')).toBeVisible();
  await page.getByLabel('Name of your organisation').fill('Casey’s Clinic');
  await page.getByTestId('create-workspace').click();
  await expect(page.getByTestId('problem')).toBeVisible();
  await expect(page.getByTestId('workspace-name')).toHaveCount(0);
});
