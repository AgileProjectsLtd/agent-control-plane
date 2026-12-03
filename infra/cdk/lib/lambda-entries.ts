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
  { name: 'control-api', entry: 'services/control-api/src/index.ts', description: 'Human management API and deployment API' },
  { name: 'ops', entry: 'services/control-api/src/ops.ts', description: 'Operator actions (seed, doctor, export/import, reconcile)', embedDefaults: true },
  { name: 'seed', entry: 'services/control-api/src/seed-resource.ts', description: 'Idempotent default seeding custom resource', embedDefaults: true },
  { name: 'model-permits', entry: 'services/model-permits/src/index.ts', description: 'Model permits and usage reports (no model or inference permission)' },
  { name: 'model-usage', entry: 'services/model-permits/src/reconcile.ts', description: 'Reconciles Bedrock invocation logs with permits (S3 events)' },
  { name: 'model-permits-maintenance', entry: 'services/model-permits/src/maintenance.ts', description: 'Expires unreported permits; checks Bedrock invocation logging (scheduled)' },
  { name: 'tool-gateway', entry: 'services/tool-gateway/src/index.ts', description: 'Controlled tool requests (only connector credential holder)' },
  { name: 'tool-dispatch', entry: 'services/tool-gateway/src/dispatch.ts', description: 'Approved action dispatcher (SQS)' },
  { name: 'run-api', entry: 'services/run-api/src/index.ts', description: 'Run registration and reported telemetry (no execution)' },
  { name: 'approvals', entry: 'services/approvals/src/index.ts', description: 'Approval inbox and decisions' },
  { name: 'approvals-maintenance', entry: 'services/approvals/src/maintenance.ts', description: 'Approval expiry and outbox recovery (scheduled)' },
  { name: 'reporting-api', entry: 'services/reporting-api/src/index.ts', description: 'Dashboards, benefits and audit' },
  { name: 'telemetry', entry: 'services/telemetry/src/index.ts', description: 'Telemetry ingestion (SQS)' },
  { name: 'telemetry-stale', entry: 'services/telemetry/src/stale.ts', description: 'Stale run detection (scheduled)' },
  { name: 'aggregates', entry: 'services/aggregates/src/index.ts', description: 'Daily rollup aggregation (scheduled)' },
  { name: 'iam-controller', entry: 'services/iam-controller/src/index.ts', description: 'Scoped IAM controller (only IAM writer)' },
];

/**
 * Bundles for the OPT-IN interactive demo stack only (infra/cdk/bin/demo.ts). The customer
 * application stack never iterates this list, so no demo code or endpoint is deployed by default.
 */
export const DEMO_LAMBDA_ENTRIES: Array<LambdaEntry & { embedDemoContent: true }> = [
  { name: 'demo-api', entry: 'services/demo-api/src/index.ts', description: 'Interactive demo: session-scoped product API and synthetic scenario ticks (demo installations only)', embedDemoContent: true },
];
