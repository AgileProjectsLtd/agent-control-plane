// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from '@playwright/test';

export async function signInAs(page: Page, userId: string): Promise<void> {
  await page.goto('/');
  await page.getByTestId(`login-${userId}`).click();
  await expect(page.getByTestId('current-user')).toContainText(userId);
}

export async function navLabels(page: Page): Promise<string[]> {
  return (await page.getByRole('navigation', { name: 'Primary' }).getByRole('link').allTextContents()).map((s) => s.trim());
}
