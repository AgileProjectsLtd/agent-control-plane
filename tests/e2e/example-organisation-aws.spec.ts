// SPDX-License-Identifier: Apache-2.0
// AI agents in the AWS account, against the local server's made-up organisation. Its "AWS account" is simulated:
// two made-up agents kept in the server's memory. These tests show what the screens say and do; they do not show
// that anything works against AWS.
import { expect, test, type Page } from '@playwright/test';
import { open, openUseCase, signInAs } from './helpers';

const IT_LEAD = ['demo-cto', 'priya.raman@wattlebrook.example'] as const;
const LINKED = 'Client enquiry assistant';
const RUNTIME = 'agentcore-runtime:us-east-1:client_enquiries-Kp4Tz8Lm2Q';
const UNLISTED = 'bedrock-agent:us-east-1:WQ7RT2M9XA';
const NEW_ENTRY = 'After-hours triage trial';

const atAws = (page: Page) => page.getByTestId('aws-link');

test('the IT lead sees the agents found in the AWS account, which is in the register and which is not', async ({ page }) => {
  await signInAs(page, ...IT_LEAD);
  // The IT view says there is something to deal with, and where.
  await expect(page.getByTestId('notice-aws_agents_unregistered')).toContainText('not in the register');
  await open(page, 'AWS agents');
  await expect(page.getByTestId('aws-simulated')).toContainText('Nothing on this page was read from a real AWS account');
  await expect(page.getByTestId('aws-agent-count')).toHaveText('2');
  await expect(page.getByTestId('aws-connection')).toContainText('us-east-1');
  await expect(page.getByTestId('aws-connection')).toContainText('switches them off and on');
  await expect(page.getByTestId('aws-agents-page')).toContainText('code that calls a model directly');
  await expect(page.getByTestId('aws-unregistered')).toContainText('1 agent is running in the AWS account and is not in the register.');
  await expect(page.getByTestId(`aws-linked-${RUNTIME}`)).toHaveText(LINKED);
  await expect(page.getByTestId(`aws-agent-${UNLISTED}`)).toContainText('after-hours-triage-trial');

  await page.getByTestId('aws-refresh').click();
  await expect(page.getByTestId('aws-said')).toHaveText('Looked at AWS: 2 agents found.');
  await expect(page.getByTestId('aws-last-check')).toContainText('by priya.raman@wattlebrook.example');
});

test('someone who does not keep the register is not offered the page, and the service refuses it too', async ({ page }) => {
  await signInAs(page, 'demo-cfo', 'marcus.oyelaran@wattlebrook.example');
  await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'AWS agents' })).toHaveCount(0);
  expect((await page.request.get('/api/v1/aws-agents', { headers: { 'x-acp-dev-user': 'demo-cfo' } })).status()).toBe(403);
  expect((await page.request.post('/api/v1/aws-agents/refresh', { headers: { 'x-acp-dev-user': 'demo-cfo' }, data: {} })).status()).toBe(403);
});

test('pausing a linked use case switches its agent off, says what AWS then reports, and resuming switches it back on', async ({ page }) => {
  await signInAs(page, ...IT_LEAD);
  await openUseCase(page, LINKED);
  await expect(page.getByTestId('use-case-coverage')).toHaveText('Enforced (simulated)');
  await expect(atAws(page)).toHaveAttribute('data-reported', 'on');
  await expect(page.getByTestId('aws-link-simulated')).toBeVisible();
  await expect(page.getByTestId('aws-reported')).toHaveText('Taking requests');

  await page.getByTestId('pause-use-case').click();
  // Before deciding, the person is told what will happen and what "switched off" does not stop.
  await expect(page.getByTestId('pause-effect')).toContainText('switches the linked AWS agent “client_enquiries” off');
  await expect(page.getByTestId('pause-effect')).toContainText('code that calls a model directly');
  await expect(page.getByTestId('pause-effect')).toContainText('Simulated');
  await page.getByTestId('pause-reason').fill('Wrong opening hours given to two clients.');
  await page.getByTestId('pause-confirm').click();
  await expect(page.getByTestId('use-case-state')).toHaveText('Paused');
  await expect(page.getByTestId('pause-notice')).toContainText('AWS reports it is refusing requests');
  await expect(atAws(page)).toHaveAttribute('data-reported', 'off');
  await expect(page.getByTestId('aws-reported')).toHaveText('Refusing requests');
  await expect(page.getByTestId('aws-problem')).toHaveCount(0);

  await page.getByTestId('primary-action').click();
  await expect(page.getByTestId('use-case-state')).toHaveText('Live');
  await expect(atAws(page)).toHaveAttribute('data-reported', 'on');
  await expect(page.getByTestId('aws-reported')).toHaveText('Taking requests');
  // Both decisions and what was done at AWS are in the history.
  await open(page, 'Audit');
  await expect(page.getByRole('main')).toContainText('AWS agent switched off');
  await expect(page.getByRole('main')).toContainText('AWS agent switched back on');
});

test('an agent nobody listed is added to the register from the page, and then counts as listed', async ({ page }) => {
  await signInAs(page, ...IT_LEAD);
  await open(page, 'AWS agents');
  await page.getByTestId(`aws-add-${UNLISTED}`).click();
  await expect(page.getByTestId('aws-prefill')).toContainText('after-hours-triage-trial');
  // What AWS knows is filled in; what only a person knows is still asked for.
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('after-hours-triage-trial');
  await expect(page.getByLabel('Who provides it?')).toHaveValue('Amazon Web Services');
  await page.getByTestId('save-use-case').click();
  await expect(page.getByTestId('use-case-form')).toContainText('Say in a sentence or two what it is for.');
  await page.getByLabel('Name', { exact: true }).fill(NEW_ENTRY);
  await page.getByLabel('Which part of the organisation uses it?').selectOption({ label: 'Corporate services' });
  await page.getByLabel('Who owns it?').fill('Priya Raman');
  await page.getByTestId('owner-is-me').click();
  await page.getByLabel('What is it for?').fill('A trial that sorts after-hours calls by urgency for the duty nurse.');
  await page.getByTestId('risk-medium').check();
  await page.getByTestId('save-use-case').click();

  await expect(page.getByTestId('use-case-name')).toHaveText(NEW_ENTRY);
  await expect(page.getByTestId('use-case-coverage')).toHaveText('Enforced (simulated)');
  await expect(atAws(page)).toContainText('after-hours-triage-trial');
  await open(page, 'AWS agents');
  await expect(page.getByTestId('aws-unregistered')).toHaveCount(0);
  await expect(page.getByTestId(`aws-linked-${UNLISTED}`)).toHaveText(NEW_ENTRY);
});

test('a link can be removed and made again; an entry without one goes back to declared', async ({ page }) => {
  await signInAs(page, ...IT_LEAD);
  await openUseCase(page, NEW_ENTRY);
  await page.getByTestId('aws-unlink').click();
  await page.getByTestId('aws-unlink-confirm').click();
  await expect(atAws(page)).toHaveCount(0);
  await expect(page.getByTestId('use-case-coverage')).toHaveText('Declared');

  await open(page, 'AWS agents');
  await expect(page.getByTestId('aws-unregistered')).toBeVisible();
  await page.getByTestId(`aws-link-${UNLISTED}`).click();
  await page.getByTestId('aws-link-choice').selectOption({ label: `${NEW_ENTRY} (Live)` });
  await page.getByTestId('aws-link-confirm').click();
  await expect(page.getByTestId('aws-said')).toHaveText(`“after-hours-triage-trial” is now linked to “${NEW_ENTRY}”.`);
  await expect(page.getByTestId('aws-unregistered')).toHaveCount(0);
});
