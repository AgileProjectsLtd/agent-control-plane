---
kind: PermissionsBoundary
schemaVersion: 1
id: workload-boundary
allowedCapabilities: [acp-agent-api, logs-write, xray-write, s3-read, dynamodb-read, sqs-consume, bedrock-invoke]
deniedServicePrefixes: [bedrock-agentcore, sagemaker, ses, sesv2, iam, organizations, aws-marketplace, secretsmanager, kms, sts]
---
# Workload permissions boundary

Every ACP-managed workload role is created with this boundary. The boundary is a **ceiling**: it allows only the
ACP agent API, logging/tracing, bounded read-only data access and synchronous model invocation
(`bedrock-invoke`, limited to model and inference-profile resources). Each role's own policy then narrows model
invocation to the exact models approved for that agent. It explicitly denies asynchronous and batch inference,
Bedrock agents, flows and knowledge-base generation, Bedrock API keys, the OpenAI-compatible endpoint, SES, IAM and
role assumption, secrets, KMS and marketplace actions.

`sts` is denied to prevent assuming other roles. Agents receive their own role credentials from the Lambda runtime.
