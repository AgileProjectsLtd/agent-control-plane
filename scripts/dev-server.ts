// SPDX-License-Identifier: Apache-2.0
// `pnpm dev` — starts the LOCAL DEMO server (in-memory, simulated AWS). Not for production.
//   pnpm dev                 fresh installation (empty states)
//   pnpm dev -- --demo       seeds clearly labelled demo data
//   pnpm dev -- --interactive-demo   anonymous interactive demo (per-visitor workspaces, simulated agents)
//   pnpm dev -- --port 9000
//   pnpm dev -- --interactive-demo --base-path /demo   emulate hosting under a path prefix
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
if (demo && interactiveDemo) {
  console.error('--demo and --interactive-demo are mutually exclusive');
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

startDevServer({ port, demo, host, interactiveDemo, basePath }).catch((e) => {
  console.error('[acp-local] failed to start:', e);
  process.exit(1);
});
