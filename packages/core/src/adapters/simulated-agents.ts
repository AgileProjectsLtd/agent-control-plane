// SPDX-License-Identifier: Apache-2.0
// A simulated connection to AI agents, for tests, the local server and the demo. It behaves as the AWS one is
// meant to (aliases that accept or refuse requests, a runtime with a deny statement) but talks to nothing: the
// "account" is a list held in memory or in the caller's own storage. Everything it reports is labelled simulated.
import type { AgentSwitchState, AwsAgentKind, AwsCostEstimate, AwsCostLine } from '@acp/contracts';
import { AgentConnectorError, type AgentConnector, type AgentCostReading, type AgentListing, type AgentReading, type AgentRef, type AgentRestore, type AgentSwitchResult } from '../ports';
import type { TableStore } from '../store';

export interface SimulatedAgent {
  kind: AwsAgentKind;
  region: string;
  resourceId: string;
  name: string;
  status: string;
  /** False: the installation may not switch it (as when switching is limited to a tag it does not carry). Default true. */
  canSwitch?: boolean;
  /** Bedrock agent: its aliases, and whether each accepts requests. */
  aliases?: Array<{ id: string; name: string; accepting: boolean }>;
  /** AgentCore runtime: true while the switch-off statement is in its resource-based policy. */
  denied?: boolean;
  /** AgentCore runtime: statements other people put in its policy, which must survive a switch-off and a switch-on. */
  otherStatements?: number;
  /** Uses reported for any month. */
  monthlyUses?: number;
  /**
   * Made-up cost lines reported for any month, as the AWS connection would return them. Absent: the simulated
   * account has no usage figures for this agent, as when CloudWatch lists none.
   */
  monthlyCost?: AwsCostLine[];
}

/** Where the simulated account is kept. */
export interface SimulatedAgentState {
  read(): Promise<SimulatedAgent[]>;
  write(agents: SimulatedAgent[]): Promise<void>;
}

export function memoryAgentState(initial: SimulatedAgent[]): SimulatedAgentState {
  let agents = structuredClone(initial);
  return { read: async () => structuredClone(agents), write: async (next) => void (agents = structuredClone(next)) };
}

/** Keeps the simulated account in one item of the caller's storage (the demo: each visitor has their own). */
export function storedAgentState(store: TableStore, initial: SimulatedAgent[] = []): SimulatedAgentState {
  const key = { pk: 'SIMULATED-AWS', sk: 'AGENTS' };
  return {
    read: async () => structuredClone(((await store.get('registry', key.pk, key.sk))?.agents as SimulatedAgent[] | undefined) ?? initial),
    write: async (agents) => store.put('registry', { ...key, agents: structuredClone(agents) }),
  };
}

export interface SimulatedConnectorOptions {
  state: SimulatedAgentState;
  mode?: 'full' | 'read-only';
  regions?: string[];
  accountId?: string;
  switchTag?: { key: string; value: string };
}

/** Faults a test can switch on. Nothing here is reachable from a request. */
export interface SimulatedFaults {
  /** Regions and kinds that cannot be listed. */
  listErrors?: Array<{ region: string; kind: AwsAgentKind; message: string }>;
  /** The whole connection is down. */
  unavailable?: boolean;
  /** Alias ids whose invocation state cannot be changed. */
  stuckAliases?: string[];
  /** Resource ids AWS refuses to let this installation switch. */
  denied?: string[];
  /** Resource ids whose state cannot be read. */
  unreadable?: string[];
  /** The estimate of cost cannot be read, while everything else can. */
  costUnavailable?: boolean;
}

export class SimulatedAgentConnector implements AgentConnector {
  readonly simulated = true;
  readonly mode: 'full' | 'read-only';
  readonly regions: readonly string[];
  readonly switchTag?: { key: string; value: string };
  readonly faults: SimulatedFaults = {};
  /** Every call made, for tests that check nothing was switched. */
  readonly calls: string[] = [];
  private readonly state: SimulatedAgentState;
  private readonly accountId: string;

  constructor(opts: SimulatedConnectorOptions) {
    this.state = opts.state;
    this.mode = opts.mode ?? 'full';
    this.regions = opts.regions ?? ['us-east-1'];
    this.accountId = opts.accountId ?? '000000000000';
    this.switchTag = opts.switchTag;
  }

  arnOf(a: Pick<SimulatedAgent, 'kind' | 'region' | 'resourceId'>): string {
    return a.kind === 'bedrock-agent' ? `arn:aws:bedrock:${a.region}:${this.accountId}:agent/${a.resourceId}` : `arn:aws:bedrock-agentcore:${a.region}:${this.accountId}:runtime/${a.resourceId}`;
  }

  private up(): void {
    if (this.faults.unavailable) throw new AgentConnectorError('unavailable', 'AWS could not be reached (simulated)');
  }

  private async find(ref: AgentRef): Promise<{ all: SimulatedAgent[]; agent: SimulatedAgent }> {
    const all = await this.state.read();
    const agent = all.find((a) => a.kind === ref.kind && a.region === ref.region && a.resourceId === ref.resourceId);
    if (!agent) throw new AgentConnectorError('not_found', 'AWS does not list this agent (simulated)');
    return { all, agent };
  }

  private reading(agent: SimulatedAgent): AgentReading {
    if (agent.kind === 'agentcore-runtime') return agent.denied ? { state: 'off', detail: 'Its policy denies every request to it.' } : { state: 'on', detail: 'Nothing in its policy stops requests to it.' };
    const aliases = agent.aliases ?? [];
    if (aliases.length === 0) return { state: 'unknown', detail: 'AWS lists no aliases for this agent, so there is nothing to switch.' };
    const refusing = aliases.filter((a) => !a.accepting).length;
    const state: AgentSwitchState = refusing === aliases.length ? 'off' : refusing === 0 ? 'on' : 'partly_off';
    return { state, detail: `${refusing} of ${aliases.length} alias${aliases.length === 1 ? '' : 'es'} refuse${refusing === 1 ? 's' : ''} requests.` };
  }

  async list(): Promise<AgentListing> {
    this.calls.push('list');
    this.up();
    const failed = new Set((this.faults.listErrors ?? []).map((e) => `${e.kind}:${e.region}`));
    const agents = (await this.state.read())
      .filter((a) => this.regions.includes(a.region) && !failed.has(`${a.kind}:${a.region}`))
      .map((a) => ({ kind: a.kind, region: a.region, resourceId: a.resourceId, arn: this.arnOf(a), name: a.name, status: a.status, canSwitch: this.mode === 'full' && a.canSwitch !== false }));
    return { agents, errors: [...(this.faults.listErrors ?? [])] };
  }

  async readUsage(agents: AgentRef[], month: string): Promise<Array<{ arn: string; uses: number | null }>> {
    this.calls.push(`usage ${month}`);
    this.up();
    const all = await this.state.read();
    return agents.map((ref) => {
      const a = all.find((x) => x.kind === ref.kind && x.region === ref.region && x.resourceId === ref.resourceId);
      return { arn: ref.arn, uses: a?.monthlyUses ?? null };
    });
  }

  async readCost(agents: AgentRef[], months: string[]): Promise<AgentCostReading[]> {
    this.calls.push(`cost ${months.join(',')}`);
    this.up();
    if (this.faults.costUnavailable) throw new AgentConnectorError('unavailable', 'CloudWatch could not be reached (simulated)');
    const all = await this.state.read();
    return agents.map((ref) => {
      const lines = all.find((x) => x.kind === ref.kind && x.region === ref.region && x.resourceId === ref.resourceId)?.monthlyCost;
      const estimate = (month: string): AwsCostEstimate => {
        if (!lines) return { month, known: false, lines: [], incomplete: false };
        const priced = lines.filter((l) => l.usdMicros !== undefined);
        return { month, known: true, lines: structuredClone(lines), ...(lines.length === 0 || priced.length > 0 ? { usdMicros: priced.reduce((a, l) => a + l.usdMicros!, 0) } : {}), incomplete: priced.length < lines.length };
      };
      return { arn: ref.arn, months: months.map(estimate) };
    });
  }

  async readState(ref: AgentRef): Promise<AgentReading> {
    this.calls.push(`state ${ref.resourceId}`);
    this.up();
    if (this.faults.unreadable?.includes(ref.resourceId)) throw new AgentConnectorError('unavailable', 'its state could not be read (simulated)');
    return this.reading((await this.find(ref)).agent);
  }

  private mayWrite(ref: AgentRef, agent: SimulatedAgent): void {
    if (this.mode !== 'full') throw new AgentConnectorError('read_only', 'this installation only reads from AWS');
    if (agent.canSwitch === false || this.faults.denied?.includes(ref.resourceId)) throw new AgentConnectorError('access_denied', 'AWS refused: this installation may not change this agent (simulated)');
  }

  async switchOff(ref: AgentRef): Promise<AgentSwitchResult> {
    this.calls.push(`switch-off ${ref.resourceId}`);
    this.up();
    const { all, agent } = await this.find(ref);
    this.mayWrite(ref, agent);
    const failures: string[] = [];
    const restore: AgentRestore = {};
    if (agent.kind === 'agentcore-runtime') {
      agent.denied = true;
      restore.statement = true;
    } else {
      const changed: string[] = [];
      for (const alias of agent.aliases ?? []) {
        if (!alias.accepting) continue;
        if (this.faults.stuckAliases?.includes(alias.id)) {
          failures.push(`Alias ${alias.name} could not be switched off.`);
          continue;
        }
        alias.accepting = false;
        changed.push(alias.id);
      }
      if (changed.length > 0) restore.aliasIds = changed;
    }
    await this.state.write(all);
    return { ...this.reading(agent), restore, failures };
  }

  async switchOn(ref: AgentRef, restore?: AgentRestore): Promise<AgentSwitchResult> {
    this.calls.push(`switch-on ${ref.resourceId}`);
    this.up();
    const { all, agent } = await this.find(ref);
    this.mayWrite(ref, agent);
    const failures: string[] = [];
    if (agent.kind === 'agentcore-runtime') {
      agent.denied = false;
    } else {
      for (const id of restore?.aliasIds ?? []) {
        const alias = agent.aliases?.find((a) => a.id === id);
        if (!alias) continue; // deleted at AWS since: nothing to put back
        if (this.faults.stuckAliases?.includes(id)) {
          failures.push(`Alias ${alias.name} could not be switched back on.`);
          continue;
        }
        alias.accepting = true;
      }
    }
    await this.state.write(all);
    return { ...this.reading(agent), failures };
  }
}
