// SPDX-License-Identifier: Apache-2.0
// Lambda bundles built by scripts/build-lambdas.ts and deployed by the application stack.
// Entry paths are relative to the repository root.

export interface LambdaEntry {
  name: string;
  entry: string;
  description: string;
  embedDefaults?: boolean;
}

export const LAMBDA_ENTRIES: LambdaEntry[] = [
  { name: 'control-api', entry: 'services/control-api/src/index.ts', description: 'Human management API: register, lifecycle decisions, settings and users' },
  { name: 'ops', entry: 'services/control-api/src/ops.ts', description: 'Operator actions (seed, export/import, aggregate, first administrator)', embedDefaults: true },
  { name: 'seed', entry: 'services/control-api/src/seed-resource.ts', description: 'Idempotent default seeding custom resource', embedDefaults: true },
  { name: 'reporting-api', entry: 'services/reporting-api/src/index.ts', description: 'Dashboards, benefits and audit' },
  { name: 'aggregates', entry: 'services/aggregates/src/index.ts', description: 'Daily rollup aggregation (scheduled)' },
];

/**
 * Bundles for the OPT-IN interactive demo stack only (infra/cdk/bin/demo.ts). The customer
 * application stack never iterates this list, so no demo code or endpoint is deployed by default.
 */
export const DEMO_LAMBDA_ENTRIES: Array<LambdaEntry & { embedDemoContent: true }> = [
  { name: 'demo-api', entry: 'services/demo-api/src/index.ts', description: 'Interactive demo: session-scoped product API over a fictional baseline (demo installations only)', embedDemoContent: true },
];
