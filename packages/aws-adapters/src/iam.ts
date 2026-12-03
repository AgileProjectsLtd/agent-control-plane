// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-explicit-any -- IAM SDK response shapes are read defensively */
// IAM controller. `AwsIamController` runs ONLY inside the privileged iam-controller Lambda,
// the single ACP function holding IAM write permissions (scoped to the ACP workload role
// path). Other functions use `IamControllerClient`, which invokes that Lambda with a
// desired-state request; the controller independently validates every request.
import {
  CreateRoleCommand,
  GetRoleCommand,
  GetRolePolicyCommand,
  IAMClient,
  ListAttachedRolePoliciesCommand,
  ListRolePoliciesCommand,
  ListRoleTagsCommand,
  PutRolePermissionsBoundaryCommand,
  PutRolePolicyCommand,
  TagRoleCommand,
  UpdateAssumeRolePolicyCommand,
} from '@aws-sdk/client-iam';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { IamController } from '@acp/core';
import {
  DENIED_INFERENCE_ACTIONS,
  decodePolicyDocument,
  normalisePolicy,
  policyHash,
  workloadRoleName,
  workloadRolePath,
  type CompiledWorkloadRole,
  type ObservedRole,
  type PolicyDocument,
} from '@acp/iam-policy-compiler';

export interface IamClientLike {
  send(command: object): Promise<Record<string, unknown>>;
}

export interface ControllerConfig {
  installationName: string;
  accountId: string;
  partition: string;
  boundaryPolicyArn: string;
}

export class IamRequestRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IamRequestRejected';
  }
}

/** Actions a compiled workload policy may allow. Anything else is rejected. */
const ALLOWED_ACTIONS = new Set([
  'execute-api:Invoke',
  'logs:CreateLogGroup',
  'logs:CreateLogStream',
  'logs:PutLogEvents',
  's3:GetObject',
  's3:GetObjectVersion',
  's3:ListBucket',
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
  'dynamodb:DescribeTable',
  'sqs:ReceiveMessage',
  'sqs:DeleteMessage',
  'sqs:GetQueueAttributes',
  'sqs:ChangeMessageVisibility',
]);

/**
 * Independent validation of a desired-state request. The controller does not trust the
 * caller's compilation: names, path, boundary, trust and policy shape must all conform.
 */
export function validateDesired(d: CompiledWorkloadRole, cfg: ControllerConfig): void {
  const problems: string[] = [];
  const agentId = d.tags?.['acp:agent-id'];
  const stage = d.tags?.['acp:stage'];
  if (typeof agentId !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(agentId)) problems.push('missing or invalid acp:agent-id tag');
  if (stage !== 'sandbox' && stage !== 'production') problems.push('missing or invalid acp:stage tag');
  if (d.tags?.['acp:managed'] !== 'true' || d.tags?.['acp:installation'] !== cfg.installationName) problems.push('ownership tags missing');
  if (!problems.length) {
    if (d.roleName !== workloadRoleName(cfg.installationName, agentId!, stage as 'sandbox' | 'production')) problems.push('role name does not match agent/stage');
  }
  if (d.path !== workloadRolePath(cfg.installationName)) problems.push('role path outside the ACP workload path');
  if (d.roleArn !== `arn:${cfg.partition}:iam::${cfg.accountId}:role${d.path}${d.roleName}`) problems.push('role ARN mismatch');
  if (d.boundaryPolicyArn !== cfg.boundaryPolicyArn) problems.push('permissions boundary must be the installation workload boundary');
  if (d.inlinePolicyName !== 'acp-workload') problems.push('unexpected inline policy name');
  const expectedTrust = {
    Version: '2012-10-17',
    Statement: [{ Sid: 'LambdaRuntimeOnly', Effect: 'Allow', Action: ['sts:AssumeRole'], Principal: { Service: 'lambda.amazonaws.com' }, Condition: { StringEquals: { 'aws:SourceAccount': cfg.accountId } } }],
  };
  if (policyHash(normalisePolicy(d.trustPolicy)) !== policyHash(normalisePolicy(expectedTrust))) problems.push('trust policy must trust only the Lambda service in this account');
  if (!d.inlinePolicy || typeof d.inlinePolicy !== 'object' || !Array.isArray(d.inlinePolicy.Statement)) problems.push('inline policy with a Statement array is required');
  const rawStatements: unknown[] = Array.isArray(d.inlinePolicy?.Statement) ? d.inlinePolicy.Statement : [];
  if (rawStatements.some((s) => !s || typeof s !== 'object')) problems.push('every policy statement must be an object');
  const stmts = rawStatements.filter((s) => s && typeof s === 'object') as PolicyDocument['Statement'];
  for (const s of stmts) {
    const actions = Array.isArray(s.Action) ? s.Action : [s.Action];
    const resources = Array.isArray(s.Resource) ? s.Resource : [s.Resource];
    if (s.Effect === 'Allow') {
      for (const a of actions) if (!ALLOWED_ACTIONS.has(a)) problems.push(`action ${a} is not permitted for workloads`);
      for (const r of resources) if (r === '*' || /^arn:[^:]+:[^:]+:[^:]*:[^:]*:\*$/.test(r)) problems.push('wildcard-only resources are not permitted in allow statements');
    }
  }
  const deny = stmts.find((s) => s.Sid === 'DenyDirectInference' && s.Effect === 'Deny');
  const denied = new Set(deny ? (Array.isArray(deny.Action) ? deny.Action : [deny.Action]) : []);
  for (const a of DENIED_INFERENCE_ACTIONS) if (!denied.has(a)) problems.push(`required deny of ${a} missing`);
  if (!stmts.some((s) => s.Sid === 'DenyEscalationAndMediatedServices' && s.Effect === 'Deny')) problems.push('required escalation deny missing');
  if ((JSON.stringify(d.inlinePolicy ?? null) ?? '').length > 10240) problems.push('inline policy too large');
  if (problems.length) throw new IamRequestRejected(problems.join('; '));
}

const isNoSuchEntity = (e: unknown) => (e as { name?: string }).name === 'NoSuchEntityException' || (e as { name?: string }).name === 'NoSuchEntity';

export class AwsIamController implements IamController {
  readonly simulated = false;
  private readonly client: IamClientLike;
  constructor(private readonly cfg: ControllerConfig, client?: IamClientLike) {
    this.client = client ?? (new IAMClient({}) as unknown as IamClientLike);
  }

  async apply(d: CompiledWorkloadRole): Promise<ObservedRole> {
    validateDesired(d, this.cfg);
    const tags = Object.entries(d.tags).map(([Key, Value]) => ({ Key, Value }));
    let existing: Record<string, any> | undefined;
    try {
      existing = ((await this.client.send(new GetRoleCommand({ RoleName: d.roleName }))) as { Role?: Record<string, any> }).Role;
    } catch (e) {
      if (!isNoSuchEntity(e)) throw e;
    }
    if (!existing) {
      await this.client.send(
        new CreateRoleCommand({
          RoleName: d.roleName,
          Path: d.path,
          AssumeRolePolicyDocument: JSON.stringify(d.trustPolicy),
          PermissionsBoundary: d.boundaryPolicyArn,
          Description: `Agent Control Plane workload role for ${d.tags['acp:agent-id']} (${d.tags['acp:stage']})`,
          MaxSessionDuration: 3600,
          Tags: tags,
        }),
      );
    } else {
      const existingTags = Object.fromEntries(((existing.Tags ?? []) as Array<{ Key: string; Value: string }>).map((t) => [t.Key, t.Value]));
      if (existing.Path !== d.path) throw new IamRequestRejected('existing role is outside the ACP workload path; refusing to modify');
      if (existingTags['acp:managed'] !== 'true' || existingTags['acp:installation'] !== this.cfg.installationName) {
        throw new IamRequestRejected('existing role is not owned by this ACP installation; adopt it for verification instead');
      }
      await this.client.send(new UpdateAssumeRolePolicyCommand({ RoleName: d.roleName, PolicyDocument: JSON.stringify(d.trustPolicy) }));
      if (existing.PermissionsBoundary?.PermissionsBoundaryArn !== d.boundaryPolicyArn) {
        await this.client.send(new PutRolePermissionsBoundaryCommand({ RoleName: d.roleName, PermissionsBoundary: d.boundaryPolicyArn }));
      }
      await this.client.send(new TagRoleCommand({ RoleName: d.roleName, Tags: tags }));
    }
    await this.client.send(new PutRolePolicyCommand({ RoleName: d.roleName, PolicyName: d.inlinePolicyName, PolicyDocument: JSON.stringify(d.inlinePolicy) }));
    return this.observe(d.roleName);
  }

  async observe(roleName: string): Promise<ObservedRole> {
    const observedAt = new Date().toISOString();
    let role: Record<string, any> | undefined;
    try {
      role = ((await this.client.send(new GetRoleCommand({ RoleName: roleName }))) as { Role?: Record<string, any> }).Role;
    } catch (e) {
      if (isNoSuchEntity(e)) return { exists: false, inlinePolicies: {}, attachedPolicyArns: [], tags: {}, complete: true, observedAt };
      throw e;
    }
    if (!role) return { exists: false, inlinePolicies: {}, attachedPolicyArns: [], tags: {}, complete: true, observedAt };
    let complete = true;
    const inlinePolicies: Record<string, unknown> = {};
    const attachedPolicyArns: string[] = [];
    const tags: Record<string, string> = {};
    try {
      let marker: string | undefined;
      do {
        const out = (await this.client.send(new ListRolePoliciesCommand({ RoleName: roleName, Marker: marker }))) as { PolicyNames?: string[]; IsTruncated?: boolean; Marker?: string };
        for (const name of out.PolicyNames ?? []) {
          const p = (await this.client.send(new GetRolePolicyCommand({ RoleName: roleName, PolicyName: name }))) as { PolicyDocument?: string };
          inlinePolicies[name] = decodePolicyDocument(p.PolicyDocument);
        }
        marker = out.IsTruncated ? out.Marker : undefined;
      } while (marker);
    } catch {
      complete = false;
    }
    try {
      let marker: string | undefined;
      do {
        const out = (await this.client.send(new ListAttachedRolePoliciesCommand({ RoleName: roleName, Marker: marker }))) as { AttachedPolicies?: Array<{ PolicyArn?: string }>; IsTruncated?: boolean; Marker?: string };
        for (const p of out.AttachedPolicies ?? []) if (p.PolicyArn) attachedPolicyArns.push(p.PolicyArn);
        marker = out.IsTruncated ? out.Marker : undefined;
      } while (marker);
    } catch {
      complete = false;
    }
    try {
      let marker: string | undefined;
      do {
        const out = (await this.client.send(new ListRoleTagsCommand({ RoleName: roleName, Marker: marker }))) as { Tags?: Array<{ Key: string; Value: string }>; IsTruncated?: boolean; Marker?: string };
        for (const t of out.Tags ?? []) tags[t.Key] = t.Value;
        marker = out.IsTruncated ? out.Marker : undefined;
      } while (marker);
    } catch {
      complete = false;
    }
    return {
      exists: true,
      roleArn: role.Arn,
      roleId: role.RoleId,
      path: role.Path,
      trustPolicy: decodePolicyDocument(role.AssumeRolePolicyDocument),
      boundaryArn: role.PermissionsBoundary?.PermissionsBoundaryArn ?? null,
      inlinePolicies,
      attachedPolicyArns,
      tags,
      complete,
      observedAt,
    };
  }
}

export type IamControllerRequest = { op: 'apply'; desired: CompiledWorkloadRole } | { op: 'observe'; roleName: string; path?: string };

export interface LambdaInvokerLike {
  send(command: object): Promise<Record<string, unknown>>;
}

/** Port implementation used by control-plane functions: delegates to the iam-controller Lambda. */
export class IamControllerClient implements IamController {
  readonly simulated = false;
  private readonly client: LambdaInvokerLike;
  constructor(private readonly functionName: string, client?: LambdaInvokerLike) {
    this.client = client ?? (new LambdaClient({}) as unknown as LambdaInvokerLike);
  }
  private async call(req: IamControllerRequest): Promise<ObservedRole> {
    const out = (await this.client.send(new InvokeCommand({ FunctionName: this.functionName, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify(req)) }))) as { Payload?: Uint8Array; FunctionError?: string };
    const text = out.Payload ? Buffer.from(out.Payload).toString('utf8') : '';
    if (out.FunctionError) throw new Error(`iam-controller failed: ${text.slice(0, 500)}`);
    const parsed = JSON.parse(text) as { ok: boolean; observed?: ObservedRole; error?: string };
    if (!parsed.ok || !parsed.observed) throw new Error(`iam-controller rejected request: ${parsed.error ?? 'unknown'}`);
    return parsed.observed;
  }
  apply(desired: CompiledWorkloadRole) {
    return this.call({ op: 'apply', desired });
  }
  observe(roleName: string, path?: string) {
    return this.call({ op: 'observe', roleName, path });
  }
}
