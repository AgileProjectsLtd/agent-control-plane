// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from '@playwright/test';

export async function signInAs(page: Page, userId: string): Promise<void> {
  await page.goto('/');
  await page.getByTestId(`login-${userId}`).click();
  await expect(page.getByTestId('current-user')).toContainText(userId);
}

export async function navLabels(page: Page): Promise<string[]> {
  // The label only: Approvals also carries the number waiting, which is not part of what the entry is called.
  return page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link')
    .evaluateAll((links) =>
      links.map((link) => {
        const copy = link.cloneNode(true) as HTMLElement;
        copy.querySelector('[data-testid="pending-approvals"]')?.remove();
        return (copy.textContent ?? '').trim();
      }),
    );
}
