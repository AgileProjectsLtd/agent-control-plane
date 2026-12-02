// SPDX-License-Identifier: Apache-2.0
// Builds an in-memory application context (tests, local demo server). Never used in AWS.
import type { AppContext, Clock, InstallationInfo, Logger } from './index';
import { InMemoryTableStore } from './store';
import { InMemoryBlobStore, InMemoryDirectory, RecordingEmailSender, SimulatedDeploymentVerifier, SimulatedIamController, SimulatedModelInspector, SyntheticModelProvider, CollectingQueue } from './adapters/local';
import { seedDefaults } from './services/config';
import { systemClock } from './ids';

export interface LocalContext extends AppContext {
  store: InMemoryTableStore;
  blobs: InMemoryBlobStore;
  iam: SimulatedIamController;
  deployments: SimulatedDeploymentVerifier;
  directory: InMemoryDirectory;
  email: RecordingEmailSender;
  synthetic: SyntheticModelProvider;
  collectingQueue?: CollectingQueue;
}

export const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

export function createLocalContext(opts: { clock?: Clock; logger?: Logger; installation?: Partial<InstallationInfo>; queue?: boolean } = {}): LocalContext {
  const installation: InstallationInfo = {
    installationName: 'acp',
    region: 'us-east-1',
    accountId: '111111111111',
    partition: 'aws',
    agentApiId: 'localapi01',
    tablePrefix: 'acp-acp-',
    secretPrefix: 'acp/acp/',
    version: '0.1.0-local',
    local: true,
    ...opts.installation,
  };
  const synthetic = new SyntheticModelProvider();
  const queue = opts.queue ? new CollectingQueue() : undefined;
  return {
    store: new InMemoryTableStore(),
    blobs: new InMemoryBlobStore(),
    clock: opts.clock ?? systemClock,
    log: opts.logger ?? silentLogger,
    installation,
    models: { 'synthetic-demo': synthetic },
    synthetic,
    modelInspector: new SimulatedModelInspector(),
    email: new RecordingEmailSender(),
    iam: new SimulatedIamController(installation.accountId, installation.partition),
    deployments: new SimulatedDeploymentVerifier(),
    directory: new InMemoryDirectory(),
    queue,
    collectingQueue: queue,
  };
}

/** Seeds default Markdown configuration (idempotent; never overwrites customer edits). */
export async function seedFromDirectory(ctx: AppContext, dir: string, actor = 'system') {
  const { loadConfigDirectory } = await import('@acp/config');
  const loaded = loadConfigDirectory(dir);
  if (loaded.errors.length) throw new Error(`invalid defaults: ${JSON.stringify(loaded.errors)}`);
  const sources = [...loaded.documents.values()].map((d) => ({ docId: d.docId, markdown: loaded.sources.get(d.docId)! }));
  return seedDefaults(ctx, sources, actor);
}
