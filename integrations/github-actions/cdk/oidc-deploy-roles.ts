// SPDX-License-Identifier: Apache-2.0
// Recipe (not part of ACP's stacks): GitHub OIDC deployer roles for one agent, scoped by
// repository, branch/tag and GitHub environment, with iam:PassRole limited to the exact
// ACP workload role for that stage. Deploy in the agent team's account with their own CDK app.
//
// Bind each resulting role in ACP as a `deployer` for its stage:
//   POST /api/v1/agents/<agentId>/bindings {kind:"deployer", stage:"production", roleArn:<output>}
import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

export interface DeployRolesProps extends StackProps {
  githubRepo: string; // owner/repo
  agentId: string;
  sandboxWorkloadRoleArn: string;
  productionWorkloadRoleArn: string;
  acpAgentApiArnPrefix: string; // arn:aws:execute-api:<region>:<acct>:<apiId>
  /** Existing OIDC provider ARN for token.actions.githubusercontent.com (one per account). */
  oidcProviderArn: string;
}

export class AgentDeployRolesStack extends Stack {
  constructor(scope: Construct, id: string, p: DeployRolesProps) {
    super(scope, id, p);
    const provider = iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(this, 'GitHub', p.oidcProviderArn);
    const mk = (stage: 'sandbox' | 'production', environment: string, workloadRoleArn: string, refCondition: string) => {
      const role = new iam.Role(this, `${stage}Deployer`, {
        roleName: `${p.agentId}-${stage === 'production' ? 'prod' : 'sandbox'}-deployer`,
        path: '/ci/',
        maxSessionDuration: undefined,
        assumedBy: new iam.FederatedPrincipal(
          provider.openIdConnectProviderArn,
          {
            StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com', 'token.actions.githubusercontent.com:sub': `repo:${p.githubRepo}:environment:${environment}` },
            StringLike: { 'token.actions.githubusercontent.com:ref': refCondition },
          },
          'sts:AssumeRoleWithWebIdentity',
        ),
      });
      // Scoped PassRole: only the ACP workload role for this stage, only to Lambda.
      role.addToPolicy(new iam.PolicyStatement({ sid: 'PassOnlyApprovedWorkloadRole', actions: ['iam:PassRole'], resources: [workloadRoleArn], conditions: { StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } } }));
      // ACP deployment API only (never /agent/v1: deployers cannot invoke models).
      role.addToPolicy(new iam.PolicyStatement({ sid: 'AcpDeployApi', actions: ['execute-api:Invoke'], resources: [`${p.acpAgentApiArnPrefix}/*/*/deploy/v1/agents/${p.agentId}/*`] }));
      // Read-only verification of the deployed version.
      role.addToPolicy(new iam.PolicyStatement({ sid: 'ReadOwnFunction', actions: ['lambda:GetFunction'], resources: [`arn:${this.partition}:lambda:${this.region}:${this.account}:function:${p.agentId}-*`] }));
      // Explicitly deny boundary/role tampering and alternate roles.
      role.addToPolicy(new iam.PolicyStatement({
        sid: 'DenyRoleTampering',
        effect: iam.Effect.DENY,
        actions: ['iam:DeleteRolePermissionsBoundary', 'iam:PutRolePermissionsBoundary', 'iam:PutRolePolicy', 'iam:AttachRolePolicy', 'iam:UpdateAssumeRolePolicy', 'iam:CreateRole', 'iam:DeleteRole', 'bedrock:*'],
        resources: ['*'],
      }));
      new CfnOutput(this, `${stage}DeployerRoleArn`, { value: role.roleArn });
      return role;
    };
    mk('sandbox', 'agent-sandbox', p.sandboxWorkloadRoleArn, 'refs/heads/*');
    mk('production', 'agent-production', p.productionWorkloadRoleArn, 'refs/tags/v*');
    // CDK deployments run CloudFormation with the bootstrap execution role. Bootstrap the agent
    // account with a restricted execution policy (cdk bootstrap --cloudformation-execution-policies)
    // that also limits iam:PassRole to the workload role ARNs above; the default
    // AdministratorAccess execution policy would let a pipeline pass any role.
  }
}
