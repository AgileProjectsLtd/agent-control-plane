// SPDX-License-Identifier: Apache-2.0
// Fleet test stack: the same agent zip deployed once per test agent (`<agentId>-prod`, handler `index.ask`) under
// the workload role ACP created for that agent, plus a schedule group and a scheduler role that may invoke only
// the `live` aliases. The schedules themselves are created by the fleet driver. Not part of an ACP installation.
import { CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import { Construct } from 'constructs';

export interface FleetAgent {
  agentId: string;
  /** Workload role ACP created for the agent's production stage. */
  roleArn: string;
}

/** The `-c fleetConfig=<path>` JSON written by the fleet driver. */
export interface FleetConfig {
  stackName: string;
  installationName: string;
  account: string;
  region: string;
  acpEndpoint: string;
  model: string;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  artifactZipPath: string;
  agents: FleetAgent[];
}

export interface FleetStackProps extends StackProps {
  installationName: string;
  acpEndpoint: string;
  /** ACP catalogue alias every agent asks a permit for. */
  model: string;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  artifactZipPath: string;
  agents: FleetAgent[];
}

/**
 * Tags on every fleet resource. IAM (and CloudWatch Logs) accept only letters, digits, spaces and `_.:/=+-@` in
 * tag values, so ManagedBy uses a dash where the invoice-review stack uses parentheses.
 */
export const fleetTags = (installationName: string): Record<string, string> => ({
  'acp:fleet': installationName,
  Application: 'acp-fleet-test',
  ManagedBy: 'fleet test - not Agent Control Plane',
});

const AGENT_ID_RE = /^[a-z][a-z0-9-]{0,58}$/; // ACP agent ID, short enough for `<agentId>-prod` (64 characters)
const INSTALLATION_RE = /^[a-z][a-z0-9-]{1,30}$/;
const ROLE_ARN_RE = /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]+$/;

/** Validates the fleet config JSON; throws with every problem found. */
export function parseFleetConfig(raw: unknown): FleetConfig {
  const errors: string[] = [];
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const str = (k: string, re?: RegExp) => {
    const v = o[k];
    if (typeof v !== 'string' || !v || (re && !re.test(v))) errors.push(`${k} is missing or invalid`);
    return v as string;
  };
  const optInt = (k: string) => {
    const v = o[k];
    if (v !== undefined && (!Number.isSafeInteger(v) || (v as number) < 1)) errors.push(`${k} must be a positive integer`);
    return v as number | undefined;
  };
  const cfg: FleetConfig = {
    stackName: str('stackName', /^[A-Za-z][A-Za-z0-9-]{0,127}$/),
    installationName: str('installationName', INSTALLATION_RE),
    account: str('account', /^\d{12}$/),
    region: str('region', /^[a-z]{2}(-[a-z]+)+-\d$/),
    acpEndpoint: str('acpEndpoint', /^https:\/\/\S+$/),
    model: str('model'),
    maxInputTokens: optInt('maxInputTokens'),
    maxOutputTokens: optInt('maxOutputTokens'),
    artifactZipPath: str('artifactZipPath', /^\//),
    agents: [],
  };
  if (!Array.isArray(o.agents) || o.agents.length === 0) errors.push('agents must be a non-empty array');
  else {
    const seen = new Set<string>();
    o.agents.forEach((a: unknown, i) => {
      const { agentId, roleArn } = (a ?? {}) as Record<string, unknown>;
      if (typeof agentId !== 'string' || !AGENT_ID_RE.test(agentId)) errors.push(`agents[${i}].agentId is missing or invalid`);
      else if (seen.has(agentId)) errors.push(`agents[${i}].agentId ${agentId} is repeated`);
      if (typeof roleArn !== 'string' || !ROLE_ARN_RE.test(roleArn)) errors.push(`agents[${i}].roleArn is missing or invalid`);
      seen.add(agentId as string);
      cfg.agents.push({ agentId: agentId as string, roleArn: roleArn as string });
    });
  }
  if (errors.length) throw new Error(`invalid fleet config: ${errors.join('; ')}`);
  return cfg;
}

export class FleetStack extends Stack {
  constructor(scope: Construct, id: string, props: FleetStackProps) {
    super(scope, id, props);
    const code = lambda.Code.fromAsset(props.artifactZipPath);
    const fleet = props.agents.map(({ agentId, roleArn }) => {
      const agent = new Construct(this, agentId);
      const functionName = `${agentId}-prod`;
      // Imported, immutable: the stack can neither change the ACP workload role nor its boundary.
      const role = iam.Role.fromRoleArn(agent, 'WorkloadRole', roleArn, { mutable: false });
      const fn = new lambda.Function(agent, 'Function', {
        functionName,
        handler: 'index.ask',
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        code,
        role,
        timeout: Duration.seconds(60),
        memorySize: 256,
        // AWS_REGION is set by Lambda itself (reserved).
        environment: {
          AGENT_CONTROL_ENDPOINT: props.acpEndpoint,
          ACP_AGENT_ID: agentId,
          ACP_MODEL: props.model,
          MAX_INPUT_TOKENS: String(props.maxInputTokens ?? 1000),
          MAX_OUTPUT_TOKENS: String(props.maxOutputTokens ?? 200),
        },
        // The ACP workload policy allows logs only for /aws/lambda/<agentId>-prod*.
        logGroup: new logs.LogGroup(agent, 'Logs', { logGroupName: `/aws/lambda/${functionName}`, retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
      });
      const version = fn.currentVersion;
      // Async invocations are never retried and are dropped once stale: a fleet call never runs late.
      const alias = new lambda.Alias(agent, 'Live', { aliasName: 'live', version, retryAttempts: 0, maxEventAge: Duration.minutes(2) });
      return { agentId, fn, version, alias };
    });

    const groupName = `acp-${props.installationName}-fleet`;
    new scheduler.CfnScheduleGroup(this, 'ScheduleGroup', { name: groupName });
    const schedulerRole = new iam.Role(this, 'SchedulerRole', {
      roleName: `acp-${props.installationName}-fleet-scheduler`,
      description: 'EventBridge Scheduler role for the ACP fleet test: invokes the fleet agent aliases only',
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': this.account } } }),
    });
    schedulerRole.addToPolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: fleet.map((f) => f.alias.functionArn) }));

    for (const [k, v] of Object.entries(fleetTags(props.installationName))) Tags.of(this).add(k, v);

    new CfnOutput(this, 'FleetFunctions', {
      value: this.toJsonString(fleet.map((f) => ({ agentId: f.agentId, functionName: f.fn.functionName, functionArn: f.fn.functionArn, version: f.version.version, aliasArn: f.alias.functionArn }))),
    });
    new CfnOutput(this, 'SchedulerRoleArn', { value: schedulerRole.roleArn });
    new CfnOutput(this, 'ScheduleGroupName', { value: groupName });
  }
}
