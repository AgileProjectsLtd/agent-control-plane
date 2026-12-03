// SPDX-License-Identifier: Apache-2.0
// Compiles typed capability grants into validated IAM documents. Never accepts raw
// IAM JSON from users. Unsupported capabilities are rejected, never broadened.
import { createHash } from 'node:crypto';
import type { AgentPermissionsDocument, PermissionsBoundaryDocument, Stage } from '@acp/contracts';

export interface InstallationIamContext {
  partition: string; // aws, aws-cn, aws-us-gov
  accountId: string;
  region: string;
  installationName: string;
  /** API Gateway HTTP API id serving /agent/v1. */
  agentApiId: string;
  /** Name prefix of ACP DynamoDB tables (denied to workloads). */
  tablePrefix: string;
  /** Secrets Manager name prefix used for connector credentials (denied). */
  secretPrefix: string;
}

export interface PolicyStatement {
  Sid: string;
  Effect: 'Allow' | 'Deny';
  Action: string[];
  Resource: string[] | string;
  Condition?: Record<string, Record<string, string | string[]>>;
}
export interface PolicyDocument {
  Version: '2012-10-17';
  Statement: PolicyStatement[];
}

export interface CompiledWorkloadRole {
  roleName: string;
  path: string;
  roleArn: string;
  trustPolicy: PolicyDocument;
  inlinePolicyName: string;
  inlinePolicy: PolicyDocument;
  boundaryPolicyName: string;
  boundaryPolicyArn: string;
  tags: Record<string, string>;
  hashes: { trust: string; inline: string; boundary: string };
  desiredHash: string;
}

export class IamCompileError extends Error {
  constructor(public readonly problems: string[]) {
    super(problems.join('; '));
    this.name = 'IamCompileError';
  }
}

/**
 * Inference paths always denied to workloads. Synchronous model invocation (bedrock:InvokeModel and
 * bedrock:InvokeModelWithResponseStream, which also authorise Converse and ConverseStream) is NOT in this
 * list: it is allowed only on the exact model and inference-profile ARNs approved for the agent
 * (see MODEL_INVOKE_ACTIONS), and the boundary caps it to model resources in this account.
 */
export const MODEL_INVOKE_ACTIONS = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];
/**
 * Asynchronous invocation (the StartAsyncInvoke operation) has no IAM action of its own: AWS authorises it as
 * bedrock:InvokeModel on an async-invoke resource. It is therefore denied by resource (see denyStatements),
 * not by an action name in the list below.
 */
export const ASYNC_INVOKE_RESOURCE = 'async-invoke/*';
/** The account's default Bedrock project: the resource the opt-in `bedrock-default-project` capability adds. */
export const DEFAULT_PROJECT_RESOURCE = 'project/default';
export const DENIED_INFERENCE_ACTIONS = [
  'bedrock:CreateModelInvocationJob',
  'bedrock:InvokeAgent',
  'bedrock:InvokeInlineAgent',
  'bedrock:InvokeFlow',
  'bedrock:RetrieveAndGenerate',
  'bedrock:RetrieveAndGenerateStream',
  'bedrock:CreateModelCustomizationJob',
  'bedrock:CreateInferenceProfile',
  'bedrock:PutModelInvocationLoggingConfiguration',
  'bedrock:DeleteModelInvocationLoggingConfiguration',
  // Bedrock API keys (bearer tokens): a workload signs its requests with its role's credentials only.
  'bedrock:CallWithBearerToken',
  // The OpenAI-compatible endpoint has its own IAM namespace and is not a governed inference path.
  'bedrock-mantle:*',
  'bedrock-agentcore:*',
  'sagemaker:InvokeEndpoint',
  'sagemaker:InvokeEndpointAsync',
  'sagemaker:InvokeEndpointWithResponseStream',
];
export const DENIED_ESCALATION_ACTIONS = [
  'iam:*',
  'sts:AssumeRole',
  'sts:AssumeRoleWithWebIdentity',
  'sts:AssumeRoleWithSAML',
  'organizations:*',
  'aws-marketplace:*',
  'ses:*',
  'sesv2:*',
  'lambda:UpdateFunctionCode',
  'lambda:UpdateFunctionConfiguration',
  'lambda:CreateFunction',
  'lambda:InvokeFunction',
  'lambda:AddPermission',
  'lambda:PublishVersion',
  'lambda:UpdateAlias',
  'lambda:CreateEventSourceMapping',
  'ecs:RunTask',
  'ecs:StartTask',
  'states:StartExecution',
  'kms:Decrypt',
  'kms:CreateGrant',
];

const CAPABILITY_ACTIONS: Record<string, { actions: string[]; service: string }> = {
  's3-read': { actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:ListBucket'], service: 's3' },
  'dynamodb-read': { actions: ['dynamodb:GetItem', 'dynamodb:BatchGetItem', 'dynamodb:Query', 'dynamodb:DescribeTable'], service: 'dynamodb' },
  'sqs-consume': { actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes', 'sqs:ChangeMessageVisibility'], service: 'sqs' },
};

const ARN_RE = /^arn:(aws|aws-cn|aws-us-gov):([a-z0-9-]+):([a-z0-9-]*):(\d{12})?:([A-Za-z0-9_./:+=,@-]{1,1000})$/;
const S3_ARN_RE = /^arn:(aws|aws-cn|aws-us-gov):s3:::[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](\/[A-Za-z0-9_./+=,@-]{0,900})?$/;
const MAX_ROLE_NAME = 64;
const MAX_INLINE_POLICY_CHARS = 10240;
const MAX_MANAGED_POLICY_CHARS = 6144;

/** SHA-256 of the canonical JSON. A missing document (undefined) hashes as `null`, so it can never match a real policy. */
export const policyHash = (doc: unknown): string => createHash('sha256').update(stableStringify(doc) ?? 'null').digest('hex');

export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Policy JSON size as IAM counts it (whitespace excluded). */
export const policySize = (doc: PolicyDocument): number => JSON.stringify(doc).length;

export function workloadRoleName(installationName: string, agentId: string, stage: Stage): string {
  const s = stage === 'production' ? 'prod' : 'sbx';
  let name = `acp-${installationName}-${agentId}-${s}`;
  if (name.length > MAX_ROLE_NAME) {
    const h = createHash('sha256').update(name).digest('hex').slice(0, 8);
    name = `${name.slice(0, MAX_ROLE_NAME - 9)}-${h}`;
  }
  return name;
}

export const workloadRolePath = (installationName: string): string => `/acp/${installationName}/workloads/`;
export const boundaryPolicyName = (installationName: string): string => `acp-${installationName}-workload-boundary`;

export function validateArn(arn: string, expectedService?: string, ctx?: InstallationIamContext): string | null {
  if (arn.includes('*') || arn.includes('?')) return `wildcards are not permitted: ${arn}`;
  const m = ARN_RE.exec(arn);
  if (!m) return `malformed ARN: ${arn}`;
  if (expectedService && m[2] !== expectedService) return `expected ${expectedService} ARN: ${arn}`;
  if (m[2] === 's3' && !S3_ARN_RE.test(arn)) return `malformed S3 ARN: ${arn}`;
  if (ctx && m[1] !== ctx.partition) return `ARN partition ${m[1]} does not match installation partition ${ctx.partition}`;
  return null;
}

/** Statements shared by boundary and inline policy that must always deny. */
function denyStatements(ctx: InstallationIamContext, deniedPrefixes: string[]): PolicyStatement[] {
  const p = ctx.partition;
  const prefixActions = deniedPrefixes.map((s) => `${s}:*`);
  return [
    { Sid: 'DenyDirectInference', Effect: 'Deny', Action: DENIED_INFERENCE_ACTIONS, Resource: '*' },
    { Sid: 'DenyAsyncInference', Effect: 'Deny', Action: ['bedrock:InvokeModel'], Resource: [`arn:${p}:bedrock:*:*:${ASYNC_INVOKE_RESOURCE}`] },
    { Sid: 'DenyEscalationAndMediatedServices', Effect: 'Deny', Action: [...new Set([...DENIED_ESCALATION_ACTIONS, ...prefixActions])].sort(), Resource: '*' },
    {
      Sid: 'DenyAcpInternalState',
      Effect: 'Deny',
      Action: ['dynamodb:*', 's3:*', 'sqs:*', 'secretsmanager:*'],
      Resource: [
        `arn:${p}:dynamodb:${ctx.region}:${ctx.accountId}:table/${ctx.tablePrefix}*`,
        `arn:${p}:s3:::${ctx.tablePrefix}*`,
        `arn:${p}:sqs:${ctx.region}:${ctx.accountId}:${ctx.tablePrefix}*`,
        `arn:${p}:secretsmanager:${ctx.region}:${ctx.accountId}:secret:${ctx.secretPrefix}*`,
      ],
    },
  ];
}

const defaultProjectArn = (ctx: InstallationIamContext): string => `arn:${ctx.partition}:bedrock:*:${ctx.accountId}:${DEFAULT_PROJECT_RESOURCE}`;

/** Compiles the managed permissions boundary (the ceiling for every workload role). */
export function compileBoundary(ctx: InstallationIamContext, boundary: PermissionsBoundaryDocument): PolicyDocument {
  const p = ctx.partition;
  const allow: PolicyStatement[] = [];
  const caps = new Set(boundary.allowedCapabilities);
  if (caps.has('acp-agent-api')) {
    allow.push({
      Sid: 'AllowAcpAgentApi',
      Effect: 'Allow',
      Action: ['execute-api:Invoke'],
      Resource: [`arn:${p}:execute-api:${ctx.region}:${ctx.accountId}:${ctx.agentApiId}/*/*/agent/v1/*`],
    });
  }
  if (caps.has('logs-write')) {
    allow.push({ Sid: 'AllowLogs', Effect: 'Allow', Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'], Resource: [`arn:${p}:logs:${ctx.region}:${ctx.accountId}:log-group:/aws/lambda/*`] });
  }
  if (caps.has('xray-write')) allow.push({ Sid: 'AllowXRay', Effect: 'Allow', Action: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'], Resource: '*' });
  if (caps.has('bedrock-invoke')) {
    // Ceiling only: each role is limited to its approved model ARNs by its inline policy.
    allow.push({
      Sid: 'CeilingBedrockInvoke',
      Effect: 'Allow',
      Action: MODEL_INVOKE_ACTIONS,
      Resource: [`arn:${p}:bedrock:*::foundation-model/*`, `arn:${p}:bedrock:*:${ctx.accountId}:inference-profile/*`, `arn:${p}:bedrock:*:${ctx.accountId}:application-inference-profile/*`],
    });
  }
  if (caps.has('bedrock-default-project')) {
    if (!caps.has('bedrock-invoke')) throw new IamCompileError(['bedrock-default-project requires the bedrock-invoke capability']);
    // Opt-in: some Bedrock API paths also authorise the call against the account's default project.
    allow.push({ Sid: 'CeilingBedrockDefaultProject', Effect: 'Allow', Action: MODEL_INVOKE_ACTIONS, Resource: [defaultProjectArn(ctx)] });
  }
  for (const cap of ['s3-read', 'dynamodb-read', 'sqs-consume'] as const) {
    if (caps.has(cap)) allow.push({ Sid: `Ceiling${cap.replace(/(^|-)(\w)/g, (_m, _d, c: string) => c.toUpperCase())}`, Effect: 'Allow', Action: CAPABILITY_ACTIONS[cap]!.actions, Resource: '*' });
  }
  const doc: PolicyDocument = { Version: '2012-10-17', Statement: [...allow, ...denyStatements(ctx, boundary.deniedServicePrefixes ?? [])] };
  const size = policySize(doc);
  if (size > MAX_MANAGED_POLICY_CHARS) throw new IamCompileError([`boundary policy is ${size} characters; limit ${MAX_MANAGED_POLICY_CHARS}`]);
  return doc;
}

/** One approved model for an agent stage: the exact ARNs its workload role may invoke. */
export interface ModelInvokeGrant {
  ref: string;
  /** Foundation-model ARNs: the inference Region, plus every destination Region of a cross-Region profile. */
  foundationModelArns: string[];
  /** When set, the model may only be invoked through this inference profile. */
  inferenceProfileArn?: string | null;
}

// The Region may be empty: global cross-Region inference also authorises the Region-less foundation-model ARN.
const FOUNDATION_MODEL_ARN_RE = /^arn:(aws|aws-cn|aws-us-gov):bedrock:[a-z0-9-]*::foundation-model\/[A-Za-z0-9._:-]{1,200}$/;
const INFERENCE_PROFILE_ARN_RE = /^arn:(aws|aws-cn|aws-us-gov):bedrock:[a-z0-9-]+:\d{12}:(application-)?inference-profile\/[A-Za-z0-9._:-]{1,200}$/;

export interface CompileInput {
  ctx: InstallationIamContext;
  agentId: string;
  stage: Stage;
  boundary: PermissionsBoundaryDocument;
  permissions?: AgentPermissionsDocument;
  /** Approved models for this agent stage (model allowlist enforced by IAM). */
  models?: ModelInvokeGrant[];
  /** Model circuit breaker: when true, all model invocation is explicitly denied. */
  modelAccessSuspended?: boolean;
  /** Lambda function name prefix for this workload (used to scope logs). */
  functionNamePrefix?: string;
}

/** Compiles the desired workload role: trust, inline policy, boundary reference and tags. */
export function compileWorkloadRole(input: CompileInput): CompiledWorkloadRole {
  const { ctx, agentId, stage, boundary, permissions } = input;
  const problems: string[] = [];
  if (!/^\d{12}$/.test(ctx.accountId)) problems.push('invalid account id');
  if (!/^[a-z0-9]{6,20}$/.test(ctx.agentApiId)) problems.push('invalid agent API id');
  if (permissions && permissions.agentId !== agentId) problems.push(`permissions document is for ${permissions.agentId}, not ${agentId}`);
  const p = ctx.partition;
  const roleName = workloadRoleName(ctx.installationName, agentId, stage);
  const path = workloadRolePath(ctx.installationName);
  const roleArn = `arn:${p}:iam::${ctx.accountId}:role${path}${roleName}`;
  const statements: PolicyStatement[] = [
    {
      Sid: 'AcpAgentApi',
      Effect: 'Allow',
      Action: ['execute-api:Invoke'],
      Resource: [`arn:${p}:execute-api:${ctx.region}:${ctx.accountId}:${ctx.agentApiId}/*/*/agent/v1/*`],
    },
  ];
  const fnPrefix = input.functionNamePrefix ?? `${agentId}-${stage === 'production' ? 'prod' : 'sbx'}`;
  if (!/^[A-Za-z0-9_-]{1,56}$/.test(fnPrefix)) problems.push('invalid function name prefix');
  statements.push({
    Sid: 'OwnLogs',
    Effect: 'Allow',
    Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
    Resource: [`arn:${p}:logs:${ctx.region}:${ctx.accountId}:log-group:/aws/lambda/${fnPrefix}*`, `arn:${p}:logs:${ctx.region}:${ctx.accountId}:log-group:/aws/lambda/${fnPrefix}*:*`],
  });
  const allowedCaps = new Set(boundary.allowedCapabilities);
  (permissions?.grants ?? []).forEach((g, i) => {
    if (!g.stages.includes(stage)) return;
    const spec = CAPABILITY_ACTIONS[g.capability];
    if (!spec) {
      problems.push(`grant ${i}: unsupported capability ${g.capability}`);
      return;
    }
    if (!allowedCaps.has(g.capability)) problems.push(`grant ${i}: capability ${g.capability} exceeds permissions boundary`);
    if (g.mode !== 'direct') problems.push(`grant ${i}: only direct read grants compile to IAM`);
    const resources: string[] = [];
    for (const r of g.resources) {
      const err = validateArn(r, spec.service, ctx);
      if (err) problems.push(`grant ${i}: ${err}`);
      if (r.includes(ctx.tablePrefix)) problems.push(`grant ${i}: ACP internal resources cannot be granted`);
      resources.push(r);
      if (g.capability === 's3-read' && !r.includes('/')) resources.push(`${r}/*`);
    }
    statements.push({ Sid: `Grant${i}${g.capability.replace(/[^a-z]/g, '')}`, Effect: 'Allow', Action: spec.actions, Resource: resources });
  });
  statements.push(...modelStatements(input, allowedCaps, problems));
  statements.push(...denyStatements(ctx, boundary.deniedServicePrefixes ?? []));
  const inlinePolicy: PolicyDocument = { Version: '2012-10-17', Statement: statements };
  const size = policySize(inlinePolicy);
  if (size > MAX_INLINE_POLICY_CHARS) problems.push(`inline policy is ${size} characters; limit ${MAX_INLINE_POLICY_CHARS}`);
  if (problems.length) throw new IamCompileError(problems);

  const trustPolicy: PolicyDocument = {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'LambdaRuntimeOnly',
        Effect: 'Allow',
        Action: ['sts:AssumeRole'],
        Resource: '*',
        Condition: { StringEquals: { 'aws:SourceAccount': ctx.accountId } },
      },
    ],
  };
  // Principal is not part of PolicyStatement for identity policies; trust uses a dedicated field.
  (trustPolicy.Statement[0] as unknown as Record<string, unknown>).Principal = { Service: 'lambda.amazonaws.com' };
  delete (trustPolicy.Statement[0] as unknown as Record<string, unknown>).Resource;

  const bName = boundaryPolicyName(ctx.installationName);
  const boundaryPolicyArn = `arn:${p}:iam::${ctx.accountId}:policy/acp/${ctx.installationName}/${bName}`;
  const tags = {
    'acp:installation': ctx.installationName,
    'acp:agent-id': agentId,
    'acp:stage': stage,
    'acp:managed': 'true',
    Project: 'AgentControlPlane',
    ManagedBy: 'AgentControlPlane',
  };
  const boundaryDoc = compileBoundary(ctx, boundary);
  const hashes = { trust: policyHash(trustPolicy), inline: policyHash(inlinePolicy), boundary: policyHash(boundaryDoc) };
  return {
    roleName,
    path,
    roleArn,
    trustPolicy,
    inlinePolicyName: 'acp-workload',
    inlinePolicy,
    boundaryPolicyName: bName,
    boundaryPolicyArn,
    tags,
    hashes,
    desiredHash: policyHash({ roleArn, hashes, boundaryPolicyArn, tags }),
  };
}

/** Model allowlist as IAM: exact ARNs only; a tripped circuit breaker denies all invocation instead. */
function modelStatements(input: CompileInput, allowedCaps: Set<string>, problems: string[]): PolicyStatement[] {
  const { ctx } = input;
  if (input.modelAccessSuspended) return [{ Sid: 'ModelCircuitBreaker', Effect: 'Deny', Action: MODEL_INVOKE_ACTIONS, Resource: '*' }];
  const grants = input.models ?? [];
  if (!grants.length) return [];
  if (!allowedCaps.has('bedrock-invoke')) {
    problems.push('approved models require the bedrock-invoke capability in the permissions boundary');
    return [];
  }
  if ((input.boundary.deniedServicePrefixes ?? []).includes('bedrock')) {
    problems.push('the permissions boundary denies the whole bedrock service prefix, which would block approved models');
    return [];
  }
  const out: PolicyStatement[] = [];
  const direct = new Set<string>();
  grants.forEach((g, i) => {
    for (const arn of g.foundationModelArns) {
      if (!FOUNDATION_MODEL_ARN_RE.test(arn) || !arn.startsWith(`arn:${ctx.partition}:`)) problems.push(`model ${g.ref}: malformed foundation-model ARN ${arn}`);
      else if (arn.includes(':bedrock:::') && !/\/global\./.test(g.inferenceProfileArn ?? '')) problems.push(`model ${g.ref}: a Region-less foundation-model ARN is only valid with a global inference profile`);
    }
    if (!g.inferenceProfileArn) {
      g.foundationModelArns.forEach((a) => direct.add(a));
      return;
    }
    if (!INFERENCE_PROFILE_ARN_RE.test(g.inferenceProfileArn) || !g.inferenceProfileArn.includes(`:${ctx.accountId}:`)) problems.push(`model ${g.ref}: malformed inference profile ARN ${g.inferenceProfileArn}`);
    out.push({ Sid: `ApprovedModelProfile${i}`, Effect: 'Allow', Action: MODEL_INVOKE_ACTIONS, Resource: [g.inferenceProfileArn] });
    out.push({
      Sid: `ApprovedModelViaProfile${i}`,
      Effect: 'Allow',
      Action: MODEL_INVOKE_ACTIONS,
      Resource: [...g.foundationModelArns].sort(),
      Condition: { StringEquals: { 'bedrock:InferenceProfileArn': g.inferenceProfileArn } },
    });
  });
  if (direct.size) out.unshift({ Sid: 'ApprovedModels', Effect: 'Allow', Action: MODEL_INVOKE_ACTIONS, Resource: [...direct].sort() });
  if (allowedCaps.has('bedrock-default-project')) {
    // Never a grant on its own: the call must still be allowed on the model, and the project permission
    // applies only while the model being called is one of this agent's approved models or profiles.
    const approved = new Set<string>();
    for (const g of grants) {
      g.foundationModelArns.forEach((a) => approved.add(a));
      if (g.inferenceProfileArn) approved.add(g.inferenceProfileArn);
    }
    out.push({ Sid: 'ApprovedModelsDefaultProject', Effect: 'Allow', Action: MODEL_INVOKE_ACTIONS, Resource: [defaultProjectArn(ctx)], Condition: { StringEquals: { 'bedrock:ModelArn': [...approved].sort() } } });
  }
  return out;
}

// ---- observation and drift ----

export interface ObservedRole {
  exists: boolean;
  roleArn?: string;
  roleId?: string;
  path?: string;
  trustPolicy?: unknown;
  boundaryArn?: string | null;
  inlinePolicies: Record<string, unknown>;
  attachedPolicyArns: string[];
  tags: Record<string, string>;
  complete: boolean; // false when pagination or a read failed
  observedAt: string;
}

export type DriftSeverity = 'critical' | 'warning';
export interface DriftFinding {
  code:
    | 'role_missing'
    | 'role_recreated'
    | 'boundary_missing'
    | 'boundary_mismatch'
    | 'trust_mismatch'
    | 'inline_policy_mismatch'
    | 'inline_policy_missing'
    | 'unexpected_inline_policy'
    | 'unexpected_attached_policy'
    | 'ownership_tag_missing'
    | 'observation_incomplete';
  severity: DriftSeverity;
  detail: string;
}

export interface DriftReport {
  status: 'in_sync' | 'drifted' | 'unverified';
  critical: boolean;
  findings: DriftFinding[];
}

/** Decodes a URL-encoded policy document as returned by IAM. */
export function decodePolicyDocument(doc: unknown): unknown {
  if (typeof doc !== 'string') return doc;
  try {
    return JSON.parse(decodeURIComponent(doc));
  } catch {
    return JSON.parse(doc);
  }
}

/** Normalises IAM JSON so equivalent documents hash identically (single strings vs arrays). */
export function normalisePolicy(doc: unknown): unknown {
  const d = decodePolicyDocument(doc) as Record<string, unknown> | undefined;
  if (!d || typeof d !== 'object') return d;
  const raw = d.Statement === undefined ? [] : Array.isArray(d.Statement) ? d.Statement : [d.Statement];
  const stmts = raw.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null);
  const norm = (v: unknown) => (Array.isArray(v) ? [...v].map(String).sort() : v === undefined ? undefined : [String(v)]);
  return {
    Version: d.Version,
    Statement: stmts.map((s) => {
      const st = s as Record<string, unknown>;
      const principal = st.Principal as Record<string, unknown> | undefined;
      return {
        Sid: st.Sid ?? null,
        Effect: st.Effect,
        Action: norm(st.Action),
        Resource: norm(st.Resource) ?? null,
        Principal: principal ? Object.fromEntries(Object.entries(principal).map(([k, v]) => [k, norm(v)])) : null,
        Condition: st.Condition ?? null,
      };
    }),
  };
}

/** Compares desired and observed role configuration. Report-first: never repairs. */
export function computeDrift(desired: CompiledWorkloadRole, observed: ObservedRole, previousRoleId?: string): DriftReport {
  const findings: DriftFinding[] = [];
  const add = (code: DriftFinding['code'], severity: DriftSeverity, detail: string) => findings.push({ code, severity, detail });
  if (!observed.complete) add('observation_incomplete', 'warning', 'IAM observation incomplete; capability marked unverified');
  if (!observed.exists) {
    add('role_missing', 'critical', `role ${desired.roleName} not found`);
    return { status: 'drifted', critical: true, findings };
  }
  if (previousRoleId && observed.roleId && previousRoleId !== observed.roleId) {
    add('role_recreated', 'critical', `role unique id changed from ${previousRoleId} to ${observed.roleId}`);
  }
  if (!observed.boundaryArn) add('boundary_missing', 'critical', 'permissions boundary removed');
  else if (observed.boundaryArn !== desired.boundaryPolicyArn) add('boundary_mismatch', 'critical', `boundary ${observed.boundaryArn} differs from ${desired.boundaryPolicyArn}`);
  if (policyHash(normalisePolicy(observed.trustPolicy)) !== policyHash(normalisePolicy(desired.trustPolicy))) add('trust_mismatch', 'critical', 'trust policy differs from desired');
  const inline = observed.inlinePolicies[desired.inlinePolicyName];
  if (inline === undefined) add('inline_policy_missing', 'critical', `inline policy ${desired.inlinePolicyName} missing`);
  else if (policyHash(normalisePolicy(inline)) !== policyHash(normalisePolicy(desired.inlinePolicy))) add('inline_policy_mismatch', 'critical', 'inline policy differs from compiled desired state');
  for (const name of Object.keys(observed.inlinePolicies)) if (name !== desired.inlinePolicyName) add('unexpected_inline_policy', 'critical', `unexpected inline policy ${name}`);
  for (const arn of observed.attachedPolicyArns) add('unexpected_attached_policy', 'critical', `unexpected attached managed policy ${arn}`);
  if (observed.tags['acp:managed'] !== 'true' || observed.tags['acp:agent-id'] !== desired.tags['acp:agent-id']) add('ownership_tag_missing', 'warning', 'ACP ownership tags missing or changed');
  const critical = findings.some((f) => f.severity === 'critical');
  const status = critical || findings.some((f) => f.code !== 'observation_incomplete') ? 'drifted' : observed.complete ? 'in_sync' : 'unverified';
  return { status, critical, findings };
}

/** Builds a scoped iam:PassRole statement for a deployment identity. */
export function scopedPassRoleStatement(roleArns: string[]): PolicyStatement {
  for (const arn of roleArns) {
    const err = validateArn(arn, 'iam');
    if (err) throw new IamCompileError([err]);
  }
  return {
    Sid: 'PassOnlyApprovedWorkloadRoles',
    Effect: 'Allow',
    Action: ['iam:PassRole'],
    Resource: roleArns,
    Condition: { StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } },
  };
}
