// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from '@playwright/test';

/** What the server says after a suspension, word for word (packages/core/src/services/lifecycle.ts). */
export const SUSPENSION_NOTICE = 'Recorded as suspended. Agent Control Plane is not connected to this tool, so it has not been switched off: do that with its provider or owner.';

/** Picks a local demo identity. Works from the picker and, when someone is already signed in, from the switcher. */
export async function signInAs(page: Page, userId: string): Promise<void> {
  await page.goto('/');
  const pick = page.getByTestId(`login-${userId}`);
  const switcher = page.getByLabel('Local demo identity — not authentication');
  await expect(pick.or(switcher)).toBeVisible();
  if (await pick.isVisible()) await pick.click();
  else await switcher.selectOption(userId);
  await expect(page.getByTestId('current-user')).toContainText(`${userId}@example.org`);
}

export async function navLabels(page: Page): Promise<string[]> {
  return page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link')
    .evaluateAll((links) => links.map((link) => (link.textContent ?? '').trim()));
}

/** The status shown on the full Agent Card of the agent page. */
export const agentStatus = (page: Page) => page.getByTestId('agent-card-full').getByTestId('agent-status');
