// SPDX-License-Identifier: Apache-2.0
// The local server started with a ready-made workspace for a made-up organisation (Wattlebrook Veterinary Group):
// what each role is offered, belonging to more than one organisation, an invitation that is declined, a step
// a rule blocks, and deleting an organisation. The people, the organisation and every figure are made up.
import { expect, test, type Page } from '@playwright/test';
import { PEOPLE, navLabels, open, openUseCase, signInAs } from './helpers';

const WATTLEBROOK = 'Wattlebrook Veterinary Group';
const SECOND = 'Harbour Dental Group';
const at = (name: string) => `${name}@wattlebrook.example`;

const tabs = (page: Page) => page.getByRole('tab').evaluateAll((all) => all.map((t) => (t.textContent ?? '').trim()));

test('the example is labelled as made up, and each role is offered its own screens', async ({ page }) => {
  const expected: Array<{ user: string; email: string; role: string; nav: string[]; view: string | null }> = [
    { user: 'demo-ceo', email: at('helen.marsh'), role: 'Chief executive', nav: ['Overview', 'Use cases', 'Approvals', 'Rules', 'People'], view: 'Chief executive' },
    { user: 'demo-cfo', email: at('marcus.oyelaran'), role: 'Finance lead', nav: ['Overview', 'Use cases', 'Approvals', 'Cost and value', 'Rules', 'People'], view: 'Finance' },
    { user: 'demo-cto', email: at('priya.raman'), role: 'IT lead', nav: ['Overview', 'Use cases', 'Approvals', 'Cost and value', 'Rules', 'Audit', 'People'], view: 'IT' },
    { user: 'demo-compliance', email: at('tom.ashby'), role: 'Compliance lead', nav: ['Overview', 'Use cases', 'Approvals', 'Rules', 'Audit', 'People'], view: 'Compliance' },
    { user: 'demo-owner', email: at('sarah.lindqvist'), role: 'Use-case owner', nav: ['Overview', 'Use cases', 'Approvals', 'Cost and value', 'Rules', 'People'], view: null },
    { user: 'demo-administrator', email: at('jo.petrakis'), role: 'Administrator', nav: ['Overview', 'Use cases', 'Approvals', 'Rules', 'Audit', 'People', 'Settings'], view: null },
  ];
  for (const who of expected) {
    await signInAs(page, who.user, who.email);
    await expect(page.getByTestId('workspace-name')).toHaveText(WATTLEBROOK);
    await expect(page.getByTestId('demo-banner')).toContainText('Made-up example');
    await expect(page.getByTestId('current-user')).toContainText(who.role);
    expect(await navLabels(page), who.user).toEqual(who.nav);
    // One executive view each; people without one get a summary of the register instead.
    if (who.view) {
      await expect(page.getByRole('tabpanel', { name: who.view })).toBeVisible();
      await expect(page.getByTestId('dashboard-question')).toBeVisible();
      expect(await tabs(page), who.user).toEqual([]);
    } else await expect(page.getByTestId('register-summary')).toBeVisible();
    // A screen that is not offered is refused by the service as well, not only hidden.
    if (!who.nav.includes('Audit')) expect((await page.request.get('/api/v1/audit', { headers: { 'x-acp-dev-user': who.user } })).status(), who.user).toBe(403);
  }
});

test('an owner changes their own use cases and nobody else’s', async ({ page }) => {
  await signInAs(page, 'demo-owner', at('sarah.lindqvist'));
  await openUseCase(page, 'Consult notes scribe');
  await expect(page.getByTestId('edit-use-case')).toBeVisible();
  await expect(page.getByTestId('pause-use-case')).toBeVisible();
  await openUseCase(page, 'Rostering suggestions');
  await expect(page.getByTestId('edit-use-case')).toHaveCount(0);
  await expect(page.getByTestId('pause-use-case')).toHaveCount(0);
  // Everything about a use case is what its owner declared: the page says so.
  await expect(page.getByTestId('use-case-page')).toContainText('Declared');
});

test('a flagged entry says which rule it breaks and what to do; a step a rule blocks names the rule and links to it', async ({ page }) => {
  await signInAs(page, 'demo-cto', at('priya.raman'));
  // In use with no owner and no approval: flagged, never hidden.
  await openUseCase(page, 'Free online translation');
  const flags = page.getByTestId('rule-flags');
  await expect(flags.getByTestId('flag-owner_required')).toContainText('Change the details to name an owner');
  await expect(flags.getByTestId('flag-approval_before_live')).toContainText('Ask for approval');
  // A public tool recorded with information about people: an exception has been asked for and is waiting.
  await openUseCase(page, 'ChatGPT used by staff');
  await expect(page.getByTestId('flag-no_sensitive_data_in_public_tools')).toContainText('An exception has been asked for');

  // An idea with no owner cannot be assessed: the register refuses the step and names the rule.
  await open(page, 'Use cases');
  await page.getByTestId('add-use-case').click();
  await page.getByLabel('Name', { exact: true }).fill('Meeting notes helper');
  await page.getByLabel('Who provides it?').fill('Microsoft');
  await page.getByLabel('Which part of the organisation uses it?').selectOption({ index: 1 });
  await page.getByLabel('What is it for?').fill('Writes up the actions from team meetings.');
  await page.getByTestId('save-use-case').click();
  await expect(page.getByTestId('use-case-name')).toHaveText('Meeting notes helper');
  await page.getByTestId('primary-action').click();
  const rule = page.getByTestId('blocking-rule');
  await expect(rule).toContainText('Every use case has a named owner');
  await expect(page.getByTestId('use-case-state')).toHaveText('Idea');
  await rule.getByRole('link').click();
  await expect(page).toHaveURL(/\/rules#rule-owner_required$/);
  await expect(page.getByTestId('rule-owner_required')).toBeInViewport();
  // The IT lead reads the rules; switching them is for the Compliance lead or an administrator.
  await expect(page.getByRole('switch')).toHaveCount(0);
});

test('someone in two organisations chooses one, switches from the top bar, and the choice is remembered', async ({ page }) => {
  await signInAs(page, 'jordan', PEOPLE.jordan);
  // Nothing chosen yet: both are offered, with the roles held in each.
  await expect(page.getByTestId('welcome')).toBeVisible();
  await expect(page.getByTestId(`open-workspace-${SECOND}`)).toBeVisible();
  await page.getByTestId(`open-workspace-${WATTLEBROOK}`).click();
  await expect(page.getByTestId('workspace-name')).toHaveText(WATTLEBROOK);
  await expect(page.getByTestId('current-user')).toContainText('Finance lead');
  expect(await navLabels(page)).not.toContain('Settings');

  await page.getByTestId('workspace-switch').selectOption({ label: SECOND });
  await expect(page.getByTestId('workspace-name')).toHaveText(SECOND);
  await expect(page.getByTestId('current-user')).toContainText('Administrator');
  expect(await navLabels(page)).toContain('Settings');
  // Nothing of the first organisation follows them across.
  await open(page, 'Use cases');
  await expect(page.getByRole('link', { name: 'Consult notes scribe' })).toHaveCount(0);

  // The last choice is where they land next time.
  await page.goto('/');
  await expect(page.getByTestId('workspace-name')).toHaveText(SECOND);
  await page.getByTestId('workspace-switch').selectOption({ label: 'All my organisations…' });
  await expect(page.getByTestId('welcome')).toBeVisible();
  await expect(page.getByTestId(`open-workspace-${WATTLEBROOK}`)).toBeVisible();
});

test('an invitation can be declined, and it is then gone', async ({ page }) => {
  await signInAs(page, 'sam', PEOPLE.sam);
  const waiting = page.getByTestId('waiting-invitations');
  await expect(waiting).toContainText(WATTLEBROOK);
  await expect(waiting).toContainText('Use-case owner');
  await page.getByTestId(`decline-${WATTLEBROOK}`).click();
  await expect(page.getByTestId('no-invitations')).toBeVisible();
  await expect(page.getByTestId('waiting-invitations')).toHaveCount(0);
  // Declining is recorded for the organisation's administrators.
  await signInAs(page, 'demo-administrator', at('jo.petrakis'));
  await open(page, 'People');
  await expect(page.getByTestId(`invitation-${PEOPLE.sam}`)).toHaveCount(0);
  await open(page, 'Audit');
  await expect(page.getByRole('main')).toContainText('Invitation declined');
});

test('deleting an organisation needs its name typed, and leaves its people with their other organisations', async ({ page }) => {
  await signInAs(page, 'jordan', PEOPLE.jordan);
  const chooser = page.getByTestId(`open-workspace-${SECOND}`);
  if (await chooser.isVisible()) await chooser.click();
  await expect(page.getByTestId('workspace-name')).toHaveText(SECOND);
  await open(page, 'Settings');
  await page.getByTestId('delete-workspace').click();
  const confirm = page.getByTestId('delete-confirm');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('delete-name').fill(SECOND);
  await confirm.click();
  // Only Wattlebrook Veterinary Group is left, so Jordan lands straight in it.
  await expect(page.getByTestId('workspace-name')).toHaveText(WATTLEBROOK);
  await expect(page.getByTestId('workspace-switch')).toHaveCount(0);
});
