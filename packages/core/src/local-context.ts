// SPDX-License-Identifier: Apache-2.0
// Builds an in-memory application context (tests, local demo server). Never used in AWS.
import type { AppContext, Clock, InstallationInfo, Logger } from './index';
import { InMemoryTableStore } from './store';
import { InMemoryBlobStore, InMemoryDirectory } from './adapters/local';
import { systemClock } from './ids';

export interface LocalContext extends AppContext {
  store: InMemoryTableStore;
  blobs: InMemoryBlobStore;
  directory: InMemoryDirectory;
}

export const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

export function createLocalContext(opts: { clock?: Clock; logger?: Logger; installation?: Partial<InstallationInfo> } = {}): LocalContext {
  const installation: InstallationInfo = {
    installationName: 'acp',
    region: 'us-east-1',
    accountId: '111111111111',
    partition: 'aws',
    tablePrefix: 'acp-acp-',
    version: '0.1.0-local',
    local: true,
    ...opts.installation,
  };
  return {
    store: new InMemoryTableStore(),
    blobs: new InMemoryBlobStore(),
    clock: opts.clock ?? systemClock,
    log: opts.logger ?? silentLogger,
    installation,
    directory: new InMemoryDirectory(),
  };
}
