// SPDX-License-Identifier: Apache-2.0
// `pnpm dev` — starts the LOCAL development server (in-memory storage). Not for production.
//   pnpm dev                          the test harness: a few test people, no workspaces yet, any number can be made
//   pnpm dev -- --demo                the same, plus a ready-made workspace for a made-up organisation
//   pnpm dev -- --installed           as an installation: one organisation, set up by Alex, joined by invitation
//   pnpm dev -- --interactive-demo    the anonymous interactive demo (a private workspace per visitor)
//   pnpm dev -- --port 9000
//   pnpm dev -- --interactive-demo --base-path /demo   emulate hosting under a path prefix
// See scripts/local/README.md for the test people and the URLs.
import { startDevServer } from './local/dev-server';

const args = process.argv.slice(2);
const portIdx = args.indexOf('--port');
const port = portIdx >= 0 ? Number(args[portIdx + 1]) : Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('invalid --port');
  process.exit(2);
}
const demo = args.includes('--demo');
const interactiveDemo = args.includes('--interactive-demo');
const installed = args.includes('--installed');
if ([demo, interactiveDemo, installed].filter(Boolean).length > 1) {
  console.error('--demo, --installed and --interactive-demo are mutually exclusive');
  process.exit(2);
}
const hostIdx = args.indexOf('--host');
const host = hostIdx >= 0 ? args[hostIdx + 1] : undefined;
const baseIdx = args.indexOf('--base-path');
const basePath = baseIdx >= 0 ? args[baseIdx + 1] : undefined;
if (basePath !== undefined && !interactiveDemo) {
  console.error('--base-path requires --interactive-demo');
  process.exit(2);
}

startDevServer({ port, demo, installed, host, interactiveDemo, basePath }).catch((e) => {
  console.error('[acp-local] failed to start:', e);
  process.exit(1);
});
