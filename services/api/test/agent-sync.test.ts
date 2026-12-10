// SPDX-License-Identifier: Apache-2.0
// The daily look at AWS agents, run against the in-memory context and the simulated connector. createAwsContext
// is replaced; no AWS calls are made and nothing here is AWS evidence.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedAgentConnector, agentService, createLocalContext, memoryAgentState, workspaceService, type LocalContext } from '@acp/core';

const local = vi.hoisted(() => ({ ctx: undefined as unknown }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => local.ctx),
}));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { handler as syncHandler } from '../src/agent-sync';
import { handler as agentsHandler } from '../src/agents';

const ARN = 'arn:aws:lambda:eu-west-1:123456789012:function:acp-acp-agent-sync';
const ADMIN = 'head.of.it@example.org';
let root: LocalContext;
let aws: SimulatedAgentConnector;

beforeEach(() => {
  vi.mocked(createAwsContext).mockClear();
  root = createLocalContext({ clock: { now: () => new Date('2026-12-05T03:00:00.000Z') }, installation: { singleOrganisation: { adminEmail: ADMIN } } });
  aws = new SimulatedAgentConnector({
    state: memoryAgentState([
      { kind: 'agentcore-runtime', region: 'us-east-1', resourceId: 'enquiries-a1B2c3D4e5', name: 'enquiries', status: 'READY' },
      { kind: 'bedrock-agent', region: 'us-east-1', resourceId: 'AGENT12345', name: 'stock-forecaster', status: 'PREPARED', aliases: [{ id: 'LIVEALIAS1', name: 'live', accepting: true }] },
    ]),
  });
  local.ctx = root;
});

const setUp = async () => {
  root.directory.add('admin', ADMIN);
  return (await workspaceService.createWorkspace(root, { name: 'Wattlebrook Vets', currency: 'AUD' }, { userId: 'admin', claims: { sub: 'admin', username: 'admin', token_use: 'access' } })).workspace;
};

describe('agent-sync entry point', () => {
  it('does nothing where the installation has no connection, or nobody has set the organisation up', async () => {
    expect(await syncHandler(undefined, { invokedFunctionArn: ARN })).toEqual({ skipped: 'this installation has no connection to AWS agents' });
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { agents: true }, ARN);
    root.agents = aws;
    expect(await syncHandler(undefined, { invokedFunctionArn: ARN })).toEqual({ skipped: 'the organisation has not been set up' });
    expect(aws.calls).toEqual([]);
  });

  it('records what it found in the organisation’s workspace, as the system, and switches nothing', async () => {
    const workspace = await setUp();
    root.agents = aws;
    const info = vi.spyOn(root.log, 'info');
    const result = await syncHandler(undefined, { invokedFunctionArn: ARN });
    expect(result).toEqual({ found: 2, unregistered: 2, problems: 0, complete: true });
    expect(info).toHaveBeenCalledWith('agent-sync', result);
    expect(aws.calls.filter((c) => c.startsWith('switch-'))).toEqual([]);

    const view = await agentService.agentsView(workspaceService.workspaceContext(root, workspace));
    expect(view.agents.map((a) => a.name).sort()).toEqual(['enquiries', 'stock-forecaster']);
    expect(view.lastCheck).toMatchObject({ at: '2026-12-05T03:00:00.000Z', by: agentService.AWS_CONNECTION_ACTOR, complete: true });
    expect(view.simulated).toBe(true);
    // Everything it wrote is inside that workspace.
    const written = (root.store.dump().registry ?? []).filter((i) => String(i.pk).includes('AWSAGENTS'));
    expect(written).toHaveLength(3);
    expect(written.filter((i) => !String(i.pk).startsWith(`WS#${workspace.workspaceId}#`))).toEqual([]);
  });

  it('a failed look is reported, not thrown away: the check is recorded as incomplete', async () => {
    await setUp();
    root.agents = aws;
    aws.faults.unavailable = true;
    expect(await syncHandler(undefined, { invokedFunctionArn: ARN })).toMatchObject({ found: 0, complete: false });
  });
});

describe('agents entry point', () => {
  it('is the request handler and nothing else: with no connection configured it refuses, and builds no installation context', async () => {
    expect(await agentsHandler({ op: 'list' }, { invokedFunctionArn: ARN })).toEqual({ ok: false, error: { code: 'read_only', message: 'this installation has no connection to AWS agents' } });
    expect(createAwsContext).not.toHaveBeenCalled();
  });
});
