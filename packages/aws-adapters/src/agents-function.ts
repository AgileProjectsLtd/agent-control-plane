// SPDX-License-Identifier: Apache-2.0
// The two halves of the separation between the product's data and its permissions over AI agents.
//
// The agents function holds every permission to look at and switch agents, and none to the installation's data.
// It accepts a small, closed set of requests (AgentsFunctionRequest) and refuses everything else: there is no
// request that changes an alias's routing, edits a policy freely or names an agent outside the account.
//
// The API and the daily job hold no permission over agents. They hold lambda:InvokeFunction on that one function
// and reach it through RemoteAgentConnector, which is the AgentConnector the rest of the product sees.
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { AWS_AGENT_KINDS, AWS_REGION_REGEX, LAMBDA_ENV, MONTH_REGEX, type AgentsFunctionRequest, type AwsAgentKind } from '@acp/contracts';
import { AgentConnectorError, type AgentConnector, type AgentConnectorErrorCode, type AgentCostReading, type AgentListing, type AgentReading, type AgentRef, type AgentRestore, type AgentSwitchResult } from '@acp/core';
import { AwsAgentConnector, type AwsAgentClients, type AwsClientLike } from './aws-agents';
import { parseFunctionArn, type Env } from './context';

export type AgentsFunctionReply = { ok: true; result: unknown } | { ok: false; error: { code: AgentConnectorErrorCode; message: string } };

export interface AgentControlSettings {
  mode: 'full' | 'read-only';
  regions: string[];
  switchTag?: { key: string; value: string };
}

const TAG = /^([A-Za-z0-9 _.:/+@-]{1,128})=([A-Za-z0-9 _.:/+@-]{0,256})$/;
/** `key=value`, as AWS allows tag keys and values to be written. */
export function parseSwitchTag(text: string | undefined): { key: string; value: string } | undefined {
  if (!text) return undefined;
  const m = TAG.exec(text);
  if (!m || m[1]!.toLowerCase().startsWith('aws:')) throw new Error('agentTag must be key=value');
  return { key: m[1]!, value: m[2]! };
}

/** What the functions were told at install. Undefined when the installation has no connection (agentControl=off). */
export function agentControlFromEnv(env: Env): AgentControlSettings | undefined {
  const mode = env[LAMBDA_ENV.agentControl];
  if (!mode) return undefined;
  if (mode !== 'full' && mode !== 'read-only') throw new Error(`${LAMBDA_ENV.agentControl} must be full or read-only`);
  const regions = (env[LAMBDA_ENV.agentRegions] ?? '').split(',').map((r) => r.trim()).filter(Boolean);
  if (regions.length === 0 || regions.some((r) => !AWS_REGION_REGEX.test(r))) throw new Error(`${LAMBDA_ENV.agentRegions} must list AWS regions`);
  return { mode, regions: [...new Set(regions)], switchTag: parseSwitchTag(env[LAMBDA_ENV.agentTag]) };
}

// ---------------- the agents function ----------------

const refuse = (message: string): never => {
  throw new AgentConnectorError('invalid', message);
};
const RESOURCE_ID = /^[A-Za-z0-9_-]{1,100}$/;

function agentRef(v: unknown): AgentRef {
  const a = (v ?? {}) as Record<string, unknown>;
  if (!AWS_AGENT_KINDS.includes(a.kind as AwsAgentKind)) refuse('unknown kind of agent');
  if (typeof a.region !== 'string' || !AWS_REGION_REGEX.test(a.region)) refuse('region is not an AWS region');
  if (typeof a.resourceId !== 'string' || !RESOURCE_ID.test(a.resourceId)) refuse('agent id is not valid');
  if (typeof a.arn !== 'string' || a.arn.length > 300) refuse('agent ARN is not valid');
  return { kind: a.kind as AwsAgentKind, region: a.region as string, resourceId: a.resourceId as string, arn: a.arn as string };
}

/** Runs one request against the connector. Every failure comes back as a reply, never as a thrown error with internals in it. */
export async function runAgentsRequest(connector: AgentConnector, request: unknown): Promise<AgentsFunctionReply> {
  try {
    const r = (request ?? {}) as Partial<AgentsFunctionRequest> & Record<string, unknown>;
    switch (r.op) {
      case 'list':
        return { ok: true, result: await connector.list() };
      case 'usage': {
        if (typeof r.month !== 'string' || !MONTH_REGEX.test(r.month)) refuse('month must be YYYY-MM');
        if (!Array.isArray(r.agents) || r.agents.length > 500) refuse('agents must be a list of at most 500');
        return { ok: true, result: await connector.readUsage((r.agents as unknown[]).map(agentRef), r.month as string) };
      }
      case 'cost': {
        if (!Array.isArray(r.months) || r.months.length < 1 || r.months.length > 3 || r.months.some((m) => typeof m !== 'string' || !MONTH_REGEX.test(m))) refuse('months must be one to three months, each YYYY-MM');
        if (!Array.isArray(r.agents) || r.agents.length > 500) refuse('agents must be a list of at most 500');
        return { ok: true, result: await connector.readCost((r.agents as unknown[]).map(agentRef), r.months as string[]) };
      }
      case 'state':
        return { ok: true, result: await connector.readState(agentRef(r.agent)) };
      case 'switch-off':
        return { ok: true, result: await connector.switchOff(agentRef(r.agent)) };
      case 'switch-on': {
        const ids = (r.restore as AgentRestore | undefined)?.aliasIds;
        if (ids !== undefined && (!Array.isArray(ids) || ids.length > 200 || ids.some((id) => typeof id !== 'string' || !RESOURCE_ID.test(id)))) refuse('restore is not valid');
        return { ok: true, result: await connector.switchOn(agentRef(r.agent), ids ? { aliasIds: ids } : undefined) };
      }
      default:
        return refuse('unknown request');
    }
  } catch (e) {
    if (e instanceof AgentConnectorError) return { ok: false, error: { code: e.code, message: e.message } };
    return { ok: false, error: { code: 'unavailable', message: 'the request to AWS failed' } };
  }
}

/** The agents function's handler: builds the AWS connector from its environment for each invocation. */
export function createAgentsFunctionHandler(opts: { clients?: AwsAgentClients } = {}) {
  return async (event: unknown, context?: { invokedFunctionArn?: string }): Promise<AgentsFunctionReply> => {
    const env = process.env as Env;
    const settings = agentControlFromEnv(env);
    if (!settings) return { ok: false, error: { code: 'read_only', message: 'this installation has no connection to AWS agents' } };
    const where = parseFunctionArn(context?.invokedFunctionArn);
    if (!where) return { ok: false, error: { code: 'unavailable', message: 'the function could not tell which AWS account it runs in' } };
    return runAgentsRequest(new AwsAgentConnector({ ...settings, accountId: where.accountId, partition: where.partition, clients: opts.clients }), event);
  };
}

// ---------------- the caller's side ----------------

/** The connector the API and the daily job use: every call is one request to the agents function. */
export class RemoteAgentConnector implements AgentConnector {
  readonly simulated = false;
  readonly mode: 'full' | 'read-only';
  readonly regions: readonly string[];
  readonly switchTag?: { key: string; value: string };
  private readonly client: AwsClientLike;

  constructor(private readonly functionName: string, settings: AgentControlSettings, client?: AwsClientLike) {
    this.mode = settings.mode;
    this.regions = settings.regions;
    this.switchTag = settings.switchTag;
    this.client = client ?? (new LambdaClient({}) as unknown as AwsClientLike);
  }

  private async ask<T>(request: AgentsFunctionRequest): Promise<T> {
    let out: Record<string, unknown>;
    try {
      out = await this.client.send(new InvokeCommand({ FunctionName: this.functionName, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify(request)) }));
    } catch {
      throw new AgentConnectorError('unavailable', 'the function that talks to AWS about agents could not be reached');
    }
    if (out.FunctionError) throw new AgentConnectorError('unavailable', 'the function that talks to AWS about agents failed');
    let reply: AgentsFunctionReply;
    try {
      reply = JSON.parse(Buffer.from(out.Payload as Uint8Array).toString('utf8')) as AgentsFunctionReply;
    } catch {
      throw new AgentConnectorError('unavailable', 'the function that talks to AWS about agents gave an answer that could not be read');
    }
    if (!reply || reply.ok !== true) throw new AgentConnectorError(reply?.error?.code ?? 'unavailable', String(reply?.error?.message ?? 'the request to AWS failed').slice(0, 300));
    return reply.result as T;
  }

  list(): Promise<AgentListing> {
    return this.ask({ op: 'list' });
  }
  readUsage(agents: AgentRef[], month: string): Promise<Array<{ arn: string; uses: number | null }>> {
    return this.ask({ op: 'usage', month, agents });
  }
  readCost(agents: AgentRef[], months: string[]): Promise<AgentCostReading[]> {
    return this.ask({ op: 'cost', months, agents });
  }
  readState(agent: AgentRef): Promise<AgentReading> {
    return this.ask({ op: 'state', agent });
  }
  switchOff(agent: AgentRef): Promise<AgentSwitchResult> {
    if (this.mode !== 'full') return Promise.reject(new AgentConnectorError('read_only', 'this installation only reads from AWS'));
    return this.ask({ op: 'switch-off', agent });
  }
  switchOn(agent: AgentRef, restore?: AgentRestore): Promise<AgentSwitchResult> {
    if (this.mode !== 'full') return Promise.reject(new AgentConnectorError('read_only', 'this installation only reads from AWS'));
    return this.ask({ op: 'switch-on', agent, ...(restore?.aliasIds ? { restore: { aliasIds: restore.aliasIds } } : {}) });
  }
}
