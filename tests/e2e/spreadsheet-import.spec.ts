// SPDX-License-Identifier: Apache-2.0
// Another new organisation on the local server: they load a first list of use cases from a spreadsheet, then add
// one by hand and let the five questions suggest how risky it is. The tests share the server's state, so they
// run in this order and stop at the first failure.
import { expect, test } from '@playwright/test';
import { PEOPLE, open, signInAs } from './helpers';

const ORGANISATION = 'Lakeside Print';
const HEADINGS = 'Name,Kind of AI,Provider,Product,Business unit,Owner,Owner email,Who uses it,What it is for,Information it handles,Risk,In use already,What it should not be used for,Notes';
const MEETING_NOTES = 'Meeting notes assistant,Licensed assistant,Example Software Company,Example Assistant,,Jordan Lee,jordan@example.org,About 30 office staff,Writes up meeting notes for the organiser to check.,Internal information; Personal information,Low,Yes,,';
const FIT_FOR_WORK = 'Fit-for-work summaries,AI feature inside an application,Example Records Ltd,,People team,,,People managers,Summarises fit-for-work reports for a manager to check.,Health information,High,No,Not for deciding who works.,';

test.describe.configure({ mode: 'serial' });

test('a new organisation loads a first list from a spreadsheet: problems are shown beside each row and nothing is added until they say so', async ({ page }) => {
  await signInAs(page, 'jordan', PEOPLE.jordan);
  await page.getByLabel('Name of your organisation').fill(ORGANISATION);
  await page.getByTestId('create-workspace').click();
  await expect(page.getByTestId('workspace-name')).toHaveText(ORGANISATION);

  // The empty register offers the import next to adding one by hand.
  await open(page, 'Use cases');
  await page.getByTestId('import-first-list').click();
  await expect(page.getByRole('heading', { name: 'Import from a spreadsheet' })).toBeVisible();

  // The template is a CSV file made in the browser.
  const [template] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-template').click()]);
  expect(template.suggestedFilename()).toBe('ai-use-cases-template.csv');

  // Rows pasted from a spreadsheet: two good ones (one in a business unit that is not set up yet), one with
  // words the register does not know, and a second copy of the first.
  const pasted = [HEADINGS, MEETING_NOTES, FIT_FOR_WORK, 'Website chatbot,Robot,Example Web Agency,,,,,Members of the public,Answers common questions.,Public information,Extreme,Maybe,,', MEETING_NOTES].join('\n');
  await page.getByTestId('import-paste').fill(pasted);
  await page.getByTestId('import-read-paste').click();
  await expect(page.getByTestId('import-summary')).toContainText('4 rows read from the pasted rows. 1 is ready; 3 need fixing.');
  await expect(page.getByTestId('import-row-2')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('import-row-3')).toContainText('The business unit “People team” is not set up yet.');
  await expect(page.getByTestId('import-row-4')).toContainText('“Robot” is not a kind of AI.');
  await expect(page.getByTestId('import-row-4')).toContainText('“Extreme” is not a risk level. Use Low, Medium, High or Critical.');
  await expect(page.getByTestId('import-row-4')).toContainText('Under “In use already”, write Yes or No, not “Maybe”.');
  // The copy is caught by the server's check, and the message names the spreadsheet's own row.
  await expect(page.getByTestId('import-row-5')).toContainText('Row 2 has the same name.');

  // The business unit in the file is added with one click, and its row becomes ready.
  await page.getByTestId('import-add-units').click();
  await expect(page.getByTestId('import-units-added')).toBeVisible();
  await expect(page.getByTestId('import-row-3')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('import-summary')).toContainText('2 are ready; 2 need fixing.');

  // Nothing has been added so far.
  await expect(page.getByTestId('import-run')).toHaveText('Import only the 2 rows that are ready');
  await page.getByTestId('import-run').click();
  await expect(page.getByTestId('import-result')).toHaveAttribute('data-imported', '2');
  await expect(page.getByTestId('import-result')).toContainText('2 use cases were added to the register.');
  await expect(page.getByTestId('import-result')).toContainText('1 is recorded as in use and not yet approved');

  await page.getByTestId('import-open-register').click();
  await expect(page.getByTestId('use-case-count')).toHaveText('2');
  // In use and never approved: imported entries meet the rules like any other.
  await page.getByRole('link', { name: 'Meeting notes assistant', exact: true }).click();
  await expect(page.getByTestId('use-case-state')).toHaveText('Live');
  await expect(page.getByTestId('use-case-approval')).toContainText('Not yet approved');
  await expect(page.getByTestId('use-case-page')).toContainText('Declared');
});

test('the corrected file is chosen again: what is already in the register is marked and only the rest goes in', async ({ page }) => {
  await signInAs(page, 'jordan', PEOPLE.jordan);
  await open(page, 'Use cases');
  await page.getByTestId('import-use-cases').click();
  // Saved from a spreadsheet that writes semicolons, with the third row put right.
  const file = [HEADINGS, MEETING_NOTES, FIT_FOR_WORK, 'Website chatbot,Built for us,Example Web Agency,,,,,Members of the public,Answers common questions.,Public information,Medium,No,,'].join('\r\n').replaceAll(',', ';').replaceAll('Internal information; Personal information', '"Internal information; Personal information"');
  await page.getByTestId('import-file').setInputFiles({ name: 'ai-list.csv', mimeType: 'text/csv', buffer: Buffer.from(`\uFEFF${file}`, 'utf8') });
  await expect(page.getByTestId('import-summary')).toContainText('3 rows read from ai-list.csv. 1 is ready; 2 need fixing.');
  await expect(page.getByTestId('import-row-2')).toContainText('A use case with this name is already in the register.');
  await expect(page.getByTestId('import-row-3')).toContainText('A use case with this name is already in the register.');
  await expect(page.getByTestId('import-row-4')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('import-run').click();
  await expect(page.getByTestId('import-result')).toContainText('1 use case was added to the register.');
  await page.getByTestId('import-open-register').click();
  await expect(page.getByTestId('use-case-count')).toHaveText('3');

  // A workbook cannot be read, and the page says what to do instead.
  await page.getByTestId('import-use-cases').click();
  await page.getByTestId('import-file').setInputFiles({ name: 'ai-list.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('PK') });
  await expect(page.getByRole('alert')).toContainText('choose Save As and pick CSV');

  // The history says where the entries came from.
  await open(page, 'Audit');
  await expect(page.getByText('Imported from a spreadsheet.').first()).toBeVisible();
});

test('five questions suggest how much could go wrong; the person still chooses the level', async ({ page }) => {
  await signInAs(page, 'jordan', PEOPLE.jordan);
  await open(page, 'Use cases');
  await page.getByTestId('add-use-case').click();
  await expect(page.getByTestId('use-case-form')).toBeVisible();
  const suggestion = page.getByTestId('triage-suggestion');
  await expect(suggestion).toContainText('Answer all five to see a suggestion.');

  await page.getByLabel('Name', { exact: true }).fill('Fatigue risk alerts');
  await page.getByTestId('type-embedded_feature').check();
  await page.getByLabel('Who provides it?').fill('Example Records Ltd');
  await page.getByLabel('Which part of the organisation uses it?').selectOption({ label: 'People team' });
  await page.getByLabel('What is it for?').fill('Flags staff who may be too tired to work safely for a manager to review.');
  // Ticking health information answers the question about people.
  await page.getByTestId('data-health').check();
  await expect(page.getByTestId('triage-people-yes')).toBeChecked();
  await expect(suggestion).toContainText('1 of 5 answered.');

  await page.getByTestId('triage-decisions-yes').check();
  await page.getByTestId('triage-harm-yes').check();
  await page.getByTestId('triage-unchecked-no').check();
  // The questions work from the keyboard: arrow keys move between Yes and No.
  await page.getByTestId('triage-outside-yes').focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('triage-outside-no')).toBeChecked();

  await expect(suggestion).toHaveAttribute('data-level', 'high');
  await expect(suggestion).toContainText('Suggested: High, because a mistake nobody noticed could harm a person or break a law.');
  // Nothing is chosen for the person: the form still says Low until they take the suggestion or pick a level.
  await expect(page.getByTestId('risk-low')).toBeChecked();
  await expect(suggestion).toContainText('Low is chosen below, which is lower than your answers suggest.');
  await page.getByTestId('triage-use').click();
  await expect(page.getByTestId('risk-high')).toBeChecked();
  await expect(suggestion).toContainText('That is the level chosen below.');

  // Changing an answer changes the suggestion, and the person can still choose differently.
  await page.getByTestId('triage-unchecked-yes').check();
  await expect(suggestion).toHaveAttribute('data-level', 'critical');
  await expect(page.getByTestId('risk-high')).toBeChecked();

  await page.getByTestId('save-use-case').click();
  await expect(page.getByTestId('use-case-name')).toHaveText('Fatigue risk alerts');
  await expect(page.getByTestId('use-case-page')).toContainText('High');
});
