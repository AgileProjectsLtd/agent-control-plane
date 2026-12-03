// SPDX-License-Identifier: Apache-2.0
// In-memory and simulated adapters for tests and the explicitly labelled local demo.
// None of these provide AWS enforcement evidence; all report `simulated: true`.
import type { CompiledWorkloadRole, ObservedRole } from '@acp/iam-policy-compiler';
import type {
  BlobStore,
  DeploymentVerifier,
  DirectoryUser,
  EmailMessage,
  EmailSender,
  IamController,
  IdentityDirectory,
  LambdaObservation,
  ModelCatalogueInspector,
  BedrockLoggingInspector,
  BedrockLoggingStatus,
  QueueMessage,
  QueuePublisher,
} from '../ports';

export class InMemoryBlobStore implements BlobStore {
  readonly objects = new Map<string, string>();
  async putImmutable(key: string, body: string): Promise<void> {
    const existing = this.objects.get(key);
    if (existing !== undefined && existing !== body) throw new Error(`refusing to overwrite immutable object ${key}`);
    this.objects.set(key, body);
  }
  async get(key: string): Promise<string | undefined> {
    return this.objects.get(key);
  }
}

/** Simulated Bedrock invocation-logging status (local and demo). Never counts as verified evidence. */
export class SimulatedBedrockLogging implements BedrockLoggingInspector {
  async status(): Promise<BedrockLoggingStatus> {
    return { enabled: true, deliveredToAcp: true, contentDelivery: false, detail: 'simulated: no AWS account', simulated: true };
  }
}

export class SimulatedModelInspector implements ModelCatalogueInspector {
  async preflight(modelId: string) {
    return { ok: false, modelId, checks: [{ name: 'simulated', ok: false, detail: 'local mode cannot verify Bedrock model access' }] };
  }
}

export class RecordingEmailSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  failNext = false;
  async send(msg: EmailMessage) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('simulated ambiguous network failure');
    }
    this.sent.push(msg);
    return { messageId: `local-${this.sent.length}` };
  }
}

interface SimRole {
  roleName: string;
  path: string;
  roleId: string;
  trustPolicy: unknown;
  boundaryArn: string | null;
  inlinePolicies: Record<string, unknown>;
  attachedPolicyArns: string[];
  tags: Record<string, string>;
}

/** Simulated IAM controller: mirrors IAM semantics in memory for tests and demos. */
export class SimulatedIamController implements IamController {
  readonly simulated = true;
  readonly roles = new Map<string, SimRole>();
  private counter = 0;
  constructor(private readonly accountId: string, private readonly partition = 'aws') {}
  private newId() {
    this.counter++;
    return `AROASIM${String(this.counter).padStart(13, '0')}`;
  }
  async apply(d: CompiledWorkloadRole): Promise<ObservedRole> {
    const existing = this.roles.get(d.roleName);
    if (existing && existing.tags['acp:managed'] !== 'true') throw new Error('refusing to modify a role not owned by ACP');
    this.roles.set(d.roleName, {
      roleName: d.roleName,
      path: d.path,
      roleId: existing?.roleId ?? this.newId(),
      trustPolicy: d.trustPolicy,
      boundaryArn: d.boundaryPolicyArn,
      inlinePolicies: { [d.inlinePolicyName]: d.inlinePolicy },
      attachedPolicyArns: [],
      tags: d.tags,
    });
    return this.observe(d.roleName);
  }
  async observe(roleName: string): Promise<ObservedRole> {
    const r = this.roles.get(roleName);
    const observedAt = new Date().toISOString();
    if (!r) return { exists: false, inlinePolicies: {}, attachedPolicyArns: [], tags: {}, complete: true, observedAt };
    return {
      exists: true,
      roleArn: `arn:${this.partition}:iam::${this.accountId}:role${r.path}${r.roleName}`,
      roleId: r.roleId,
      path: r.path,
      trustPolicy: structuredClone(r.trustPolicy),
      boundaryArn: r.boundaryArn,
      inlinePolicies: structuredClone(r.inlinePolicies),
      attachedPolicyArns: [...r.attachedPolicyArns],
      tags: { ...r.tags },
      complete: true,
      observedAt,
    };
  }
  /** Test helpers to simulate out-of-band changes. */
  tamper(roleName: string, fn: (r: SimRole) => void) {
    const r = this.roles.get(roleName);
    if (r) fn(r);
  }
  recreate(roleName: string) {
    const r = this.roles.get(roleName);
    if (r) r.roleId = this.newId();
  }
  createCustomerRole(roleName: string, path = '/') {
    this.roles.set(roleName, { roleName, path, roleId: this.newId(), trustPolicy: {}, boundaryArn: null, inlinePolicies: {}, attachedPolicyArns: [], tags: {} });
    return `arn:${this.partition}:iam::${this.accountId}:role${path}${roleName}`;
  }
}

export class SimulatedDeploymentVerifier implements DeploymentVerifier {
  readonly simulated = true;
  readonly functions = new Map<string, LambdaObservation>();
  register(o: LambdaObservation) {
    this.functions.set(`${o.functionArn}:${o.version}`, o);
  }
  async observeLambda(functionArn: string, version: string) {
    return this.functions.get(`${functionArn}:${version}`);
  }
}

export class InMemoryDirectory implements IdentityDirectory {
  readonly simulated = true;
  readonly users = new Map<string, DirectoryUser>();
  add(userId: string, email: string, groups: string[]) {
    const u = { userId, email, enabled: true, status: 'CONFIRMED', groups };
    this.users.set(userId, u);
    return u;
  }
  async getUser(userId: string) {
    return this.users.get(userId);
  }
  async listUsers() {
    return [...this.users.values()];
  }
  async invite(email: string, groups: string[]) {
    const userId = `user-${this.users.size + 1}`;
    const u = { userId, email, enabled: true, status: 'FORCE_CHANGE_PASSWORD', groups };
    this.users.set(userId, u);
    return u;
  }
  async setGroups(userId: string, groups: string[]) {
    const u = this.users.get(userId);
    if (!u) throw new Error('user not found');
    u.groups = [...groups];
    return u;
  }
}

/** Collects published messages; tests deliver them explicitly (including duplicates). */
export class CollectingQueue implements QueuePublisher {
  readonly messages: Array<{ queue: string; msg: QueueMessage }> = [];
  async publish(queue: 'approvals' | 'telemetry', msg: QueueMessage) {
    this.messages.push({ queue, msg });
  }
  drain(queue?: string) {
    const out = this.messages.filter((m) => !queue || m.queue === queue);
    for (const m of out) this.messages.splice(this.messages.indexOf(m), 1);
    return out.map((m) => m.msg);
  }
}
