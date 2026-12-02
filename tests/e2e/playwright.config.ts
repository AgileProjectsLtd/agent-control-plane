// SPDX-License-Identifier: Apache-2.0
// E2E tests run against the LOCAL DEMO server (in-memory store, simulated AWS,
// header-based identity). They do not certify an AWS installation.
import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const port = Number(process.env.ACP_E2E_PORT ?? 8788);
const demoPort = Number(process.env.ACP_E2E_DEMO_PORT ?? 8789);
const prefixPort = Number(process.env.ACP_E2E_PREFIX_PORT ?? 8790);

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
  projects: [
    // Product console against the single-tenant local demo server (header identities).
    { name: 'chromium', testIgnore: ['**/interactive-demo.spec.ts', '**/interactive-demo-prefix.spec.ts'], use: { browserName: 'chromium' } },
    // Anonymous interactive demo: same console build, demo entry point, per-visitor workspaces.
    { name: 'interactive-demo', testMatch: '**/interactive-demo.spec.ts', use: { browserName: 'chromium', baseURL: `http://127.0.0.1:${demoPort}` } },
    // Same build served under /demo/ the way the website distribution serves the public demo (prefix stripped).
    { name: 'interactive-demo-prefix', testMatch: '**/interactive-demo-prefix.spec.ts', use: { browserName: 'chromium', baseURL: `http://127.0.0.1:${prefixPort}` } },
  ],
  webServer: [
    {
      command: `pnpm --filter @acp/console build && npx tsx scripts/dev-server.ts --demo --port ${port}`,
      cwd: root,
      url: `http://127.0.0.1:${port}/local/info`,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      // Serves the console build produced by the first server's command (static files are read per request).
      command: `npx tsx scripts/dev-server.ts --interactive-demo --port ${demoPort}`,
      cwd: root,
      url: `http://127.0.0.1:${demoPort}/config.json`,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `npx tsx scripts/dev-server.ts --interactive-demo --base-path /demo --port ${prefixPort}`,
      cwd: root,
      url: `http://127.0.0.1:${prefixPort}/demo/config.json`,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
