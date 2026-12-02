// SPDX-License-Identifier: Apache-2.0
// E2E tests run against the LOCAL DEMO server (in-memory store, simulated AWS,
// header-based identity). They do not certify an AWS installation.
import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const port = Number(process.env.ACP_E2E_PORT ?? 8788);

export default defineConfig({
  testDir: here,
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [['list']],
  outputDir: join(root, 'test-results', 'e2e'),
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'off',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    deviceScaleFactor: 1,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: `pnpm --filter @acp/console build && npx tsx scripts/dev-server.ts --demo --port ${port}`,
    cwd: root,
    url: `http://127.0.0.1:${port}/local/info`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
