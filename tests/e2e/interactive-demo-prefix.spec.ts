// SPDX-License-Identifier: Apache-2.0
// Path-prefix hosting: the unchanged console build served under /demo/, with the prefix stripped
// before the demo entry point (as the website distribution does for agentcontrolplane.app/demo/).
import { expect, test } from '@playwright/test';

test('console works under /demo/: assets, deep links, API calls and a prefix-scoped session cookie', async ({ page, context }) => {
  const outside: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/demo/')) outside.push(u.pathname);
  });
  await page.goto('/demo/');
  await expect(page.getByTestId('interactive-demo-banner')).toBeVisible();
  await expect(page.getByTestId('current-user')).toContainText('Helen Marsh');
  // Under a prefix the logo leads to the site at the root of the same origin.
  await expect(page.getByTestId('brand-website')).toHaveAttribute('href', '/');

  // Deep link: relative assets still resolve against <base href="/demo/">.
  await page.goto('/demo/use-cases/clinical-notes-scribe');
  await expect(page.getByTestId('use-case-name')).toHaveText('Clinical notes scribe');

  // Router navigation stays under the prefix; a change (who to look as: token and origin checked) works.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Use cases', exact: true }).click();
  await expect(page).toHaveURL(/\/demo\/use-cases$/);
  await page.getByTestId('demo-role').selectOption('cfo');
  await expect(page.getByTestId('current-user')).toContainText('Marcus Oyelaran');
  await expect(page).toHaveURL(/\/demo\/overview$/);

  const cookies = await context.cookies();
  expect(cookies.find((c) => c.name === 'acp_demo')?.path).toBe('/demo');
  expect(outside, 'every request stays under the prefix').toEqual([]);
});
