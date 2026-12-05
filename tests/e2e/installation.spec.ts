// SPDX-License-Identifier: Apache-2.0
// The console as an installation shows it: one organisation, set up by the administrator named at install, and
// joined only by invitation. Runs against the local server started with --installed (in-memory storage, test
// people chosen by name, no email really sent). It does not certify an installation in AWS, and it cannot show
// the Cognito sign-in page, where there is no way to register.
import { expect, test } from '@playwright/test';
import { PEOPLE, navLabels, open, signInAs } from './helpers';

const ORGANISATION = 'Harbourside Community Housing';

test.describe.configure({ mode: 'serial' });

test('before the organisation exists, a stranger with an account is offered nothing', async ({ page }) => {
  await signInAs(page, 'jordan', PEOPLE.jordan);
  await expect(page.getByTestId('welcome')).toBeVisible();
  await expect(page.getByTestId('no-invitations')).toContainText(`invite ${PEOPLE.jordan}`);
  await expect(page.getByLabel('Name of your organisation')).toHaveCount(0);
  await expect(page.getByTestId('create-workspace')).toHaveCount(0);
  // Asking the API directly is refused as well: only the administrator named at install can set it up.
  const tried = await page.request.post('/api/v1/workspaces', { headers: { 'x-acp-dev-user': 'jordan' }, data: { name: 'Mine now', currency: 'USD' } });
  expect(tried.status()).toBe(403);
});

test('the administrator named at install names the organisation and holds every role but owner', async ({ page }) => {
  await signInAs(page, 'alex', PEOPLE.alex);
  await expect(page.getByTestId('setup-intro')).toContainText('named as the first administrator when this was installed');
  await expect(page.getByTestId('no-invitations')).toHaveCount(0);
  await page.getByLabel('Name of your organisation').fill(ORGANISATION);
  await page.getByTestId('create-workspace').click();
  await expect(page.getByTestId('workspace-name')).toHaveText(ORGANISATION);
  expect(await navLabels(page)).toEqual(['Overview', 'Use cases', 'Approvals', 'AWS agents', 'Cost and value', 'Rules', 'Audit', 'People', 'Settings']);
  // One organisation per installation: a second is refused, and the console no longer offers the form.
  const second = await page.request.post('/api/v1/workspaces', { headers: { 'x-acp-dev-user': 'alex' }, data: { name: 'A second one', currency: 'USD' } });
  expect(second.status()).toBe(409);
});

test('a colleague joins by invitation: the administrator is told an email went out and which address to pass on', async ({ page }) => {
  await signInAs(page, 'alex', PEOPLE.alex);
  await open(page, 'People');
  await expect(page.getByTestId('email-sent')).toContainText('emailed a temporary password');
  await expect(page.getByTestId('sign-in-link')).toHaveText(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  await expect(page.getByTestId('no-email-sent')).toHaveCount(0);
  await page.getByLabel('Their email address').fill(PEOPLE.sam);
  await page.getByTestId('send-invitation').click();
  // Sam is one of the server's test people, so the account already exists and the page says no email was needed.
  await expect(page.getByTestId('invited')).toContainText('already have an account');
  await page.getByLabel('Their email address').fill('new.colleague@example.org');
  await page.getByTestId('send-invitation').click();
  await expect(page.getByTestId('invited')).toContainText('has been emailed a temporary password');

  await signInAs(page, 'sam', PEOPLE.sam);
  await expect(page.getByLabel('Name of your organisation')).toHaveCount(0);
  await page.getByTestId(`accept-${ORGANISATION}`).click();
  await expect(page.getByTestId('workspace-name')).toHaveText(ORGANISATION);
});

test('once the organisation exists, a stranger still sees nothing of it and cannot make another', async ({ page }) => {
  await signInAs(page, 'jordan', PEOPLE.jordan);
  await expect(page.getByTestId('welcome')).toBeVisible();
  await expect(page.getByTestId('no-invitations')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(ORGANISATION);
  await expect(page.getByTestId('create-workspace')).toHaveCount(0);
  const me = await (await page.request.get('/api/v1/me', { headers: { 'x-acp-dev-user': 'jordan' } })).json();
  expect(me.data).toMatchObject({ workspaces: [], invitations: [], canCreateWorkspace: false });
  expect((await page.request.post('/api/v1/workspaces', { headers: { 'x-acp-dev-user': 'jordan' }, data: { name: 'Mine now', currency: 'USD' } })).status()).toBe(403);
  // Alex, who set it up, is not offered a second organisation either.
  await signInAs(page, 'alex', PEOPLE.alex);
  await expect(page.getByTestId('workspace-name')).toHaveText(ORGANISATION);
  await expect(page.getByTestId('workspace-switch')).toHaveCount(0);
  await expect(page.getByTestId('create-workspace')).toHaveCount(0);
});
