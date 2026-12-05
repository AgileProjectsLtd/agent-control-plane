// SPDX-License-Identifier: Apache-2.0
// E2E tests run against the LOCAL server (in-memory storage, test people chosen by name).
// They do not certify an installation in AWS.
import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const port = Number(process.env.ACP_E2E_PORT ?? 8788);
const demoPort = Number(process.env.ACP_E2E_DEMO_PORT ?? 8789);
const prefixPort = Number(process.env.ACP_E2E_PREFIX_PORT ?? 8790);
const examplePort = Number(process.env.ACP_E2E_EXAMPLE_PORT ?? 8791);
const installedPort = Number(process.env.ACP_E2E_INSTALLED_PORT ?? 8792);

const server = (command: string, url: string) => ({ command, cwd: root, url, reuseExistingServer: false, timeout: 120_000, stdout: 'ignore' as const, stderr: 'pipe' as const });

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
    // The test harness: test people, no workspace yet, and (unlike an installation) room for several organisations.
    // The second file is another organisation on the same server, loading a first list from a spreadsheet.
    { name: 'chromium', testMatch: ['**/getting-started.spec.ts', '**/spreadsheet-import.spec.ts'], use: { browserName: 'chromium' } },
    // The local server behaving as an installation: one organisation, set up by the administrator named at
    // install and joined only by invitation. A stranger gets nowhere.
    { name: 'installation', testMatch: '**/installation.spec.ts', use: { browserName: 'chromium', baseURL: `http://127.0.0.1:${installedPort}` } },
    // The test harness with a ready-made workspace for a made-up organisation (roles, switching, an invitation waiting).
    // Its second file is the connection to AWS agents, against a simulated AWS account held in the server's memory.
    { name: 'example-organisation', testMatch: ['**/example-organisation.spec.ts', '**/example-organisation-aws.spec.ts'], use: { browserName: 'chromium', baseURL: `http://127.0.0.1:${examplePort}` } },
    // Anonymous interactive demo: same console build, demo entry point, a private workspace per visitor.
    { name: 'interactive-demo', testMatch: '**/interactive-demo.spec.ts', use: { browserName: 'chromium', baseURL: `http://127.0.0.1:${demoPort}` } },
    // Same build served under /demo/ the way the website distribution serves the public demo (prefix stripped).
    { name: 'interactive-demo-prefix', testMatch: '**/interactive-demo-prefix.spec.ts', use: { browserName: 'chromium', baseURL: `http://127.0.0.1:${prefixPort}` } },
  ],
  webServer: [
    server(`pnpm --filter @acp/console build && npx tsx scripts/dev-server.ts --port ${port}`, `http://127.0.0.1:${port}/local/info`),
    // The others serve the console build produced by the first server's command (static files are read per request).
    server(`npx tsx scripts/dev-server.ts --demo --port ${examplePort}`, `http://127.0.0.1:${examplePort}/local/info`),
    server(`npx tsx scripts/dev-server.ts --installed --port ${installedPort}`, `http://127.0.0.1:${installedPort}/local/info`),
    server(`npx tsx scripts/dev-server.ts --interactive-demo --port ${demoPort}`, `http://127.0.0.1:${demoPort}/config.json`),
    server(`npx tsx scripts/dev-server.ts --interactive-demo --base-path /demo --port ${prefixPort}`, `http://127.0.0.1:${prefixPort}/demo/config.json`),
  ],
});
