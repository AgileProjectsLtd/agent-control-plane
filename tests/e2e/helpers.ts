// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from '@playwright/test';

/** The test people of the local server (scripts/local): made up, and chosen by name, not signed in. */
export const PEOPLE = {
  alex: 'alex@example.org',
  sam: 'sam@example.org',
  jordan: 'jordan@example.org',
} as const;

/** What the console says after a pause: the register has no switch of its own. */
export const PAUSE_NOTICE = /has not been switched off/;

/**
 * Chooses a test person. Works from the first screen and, when someone is already chosen, from the
 * "Test person" list on the welcome page or in the top bar. Ends on the welcome page (nobody's workspace
 * entered yet) or inside the person's workspace. `shownAs` is what the page then calls them: their email address.
 */
export async function signInAs(page: Page, userId: string, shownAs: string): Promise<void> {
  await page.goto('/');
  const pick = page.getByTestId(`login-${userId}`);
  const switcher = page.getByLabel('Test person (not real sign-in)');
  await expect(pick.or(switcher)).toBeVisible();
  if (await pick.isVisible()) await pick.click();
  else if ((await switcher.inputValue()) !== userId) await switcher.selectOption(userId);
  await expect(page.getByTestId('welcome-user').or(page.getByTestId('current-user'))).toContainText(shownAs);
}

export async function navLabels(page: Page): Promise<string[]> {
  return page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link')
    .evaluateAll((links) => links.map((link) => (link.textContent ?? '').trim()));
}

/** Opens a screen from the navigation, the way a person would. */
export async function open(page: Page, label: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: label, exact: true }).click();
}

/** Opens a use case from the list by its name. */
export async function openUseCase(page: Page, name: string): Promise<void> {
  await open(page, 'Use cases');
  await page.getByRole('link', { name, exact: true }).first().click();
  await expect(page.getByTestId('use-case-name')).toHaveText(name);
}

/** This month as the server counts it (UTC), for example 2026-12. */
export const thisMonth = (): string => new Date().toISOString().slice(0, 7);
