// SPDX-License-Identifier: Apache-2.0
// The agent team's own stack. One stack per stage (sandbox, production). It runs under the
// workload role that Agent Control Plane provisioned for this agent/stage; ACP never deploys it.
import { CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';

export interface AgentStackProps extends StackProps {
  stage: 'sandbox' | 'production';
  /** Workload role ARN provisioned or adopted by ACP for this agent stage. */
  workloadRoleArn: string;
  /** ACP agent API base URL (stack output ApiUrl of the ACP installation). */
  acpEndpoint: string;
  /** Deterministic deployment package built by scripts/build.ts. */
  artifactZipPath: string;
  model?: string;
  apMailbox?: string;
}

export class InvoiceReviewAgentStack extends Stack {
  constructor(scope: Construct, id: string, props: AgentStackProps) {
    super(scope, id, props);
    const short = props.stage === 'production' ? 'prod' : 'sbx';
    // Imported, immutable: the agent stack can neither change the role nor its boundary.
    const role = iam.Role.fromRoleArn(this, 'WorkloadRole', props.workloadRoleArn, { mutable: false });
    const state = new dynamodb.Table(this, 'ResumeState', {
      partitionKey: { name: 'taskId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.DESTROY,
    });
    state.addGlobalSecondaryIndex({ indexName: 'pending', partitionKey: { name: 'pending', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'taskId', type: dynamodb.AttributeType.STRING } });
    const common = {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      code: lambda.Code.fromAsset(props.artifactZipPath),
      role,
      timeout: Duration.seconds(120),
      memorySize: 256,
      environment: {
        AGENT_CONTROL_ENDPOINT: props.acpEndpoint,
        STATE_TABLE: state.tableName,
        ACP_MODEL: props.model ?? 'demo-model',
        AP_MAILBOX: props.apMailbox ?? 'accounts-payable@example.org',
      },
    };
    // Function names start with `invoice-review-<stage>` so the ACP-compiled log permissions match.
    const taskFn = new lambda.Function(this, 'TaskFunction', {
      ...common,
      functionName: `invoice-review-${short}`,
      handler: 'index.handler',
      logGroup: new logs.LogGroup(this, 'TaskLogs', { logGroupName: `/aws/lambda/invoice-review-${short}`, retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
    });
    const resumeFn = new lambda.Function(this, 'ResumeFunction', {
      ...common,
      functionName: `invoice-review-${short}-resume`,
      handler: 'index.resume',
      logGroup: new logs.LogGroup(this, 'ResumeLogs', { logGroupName: `/aws/lambda/invoice-review-${short}-resume`, retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
    });
    // Immutable published versions with a controlled alias: ACP verifies the exact version.
    const version = taskFn.currentVersion;
    const alias = new lambda.Alias(this, 'LiveAlias', { aliasName: 'live', version });
    new events.Rule(this, 'ResumeSchedule', { schedule: events.Schedule.rate(Duration.minutes(5)), targets: [new targets.LambdaFunction(resumeFn.currentVersion)] });
    Tags.of(this).add('Application', 'invoice-review-agent');
    Tags.of(this).add('Stage', props.stage);
    Tags.of(this).add('ManagedBy', 'agent-team (not Agent Control Plane)');
    new CfnOutput(this, 'FunctionArn', { value: taskFn.functionArn });
    new CfnOutput(this, 'FunctionVersion', { value: version.version });
    new CfnOutput(this, 'AliasArn', { value: alias.functionArn });
    new CfnOutput(this, 'StateTableName', { value: state.tableName });
  }
}
