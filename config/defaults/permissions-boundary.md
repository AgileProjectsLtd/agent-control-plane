---
kind: PermissionsBoundary
schemaVersion: 1
id: workload-boundary
allowedCapabilities: [acp-agent-api, logs-write, xray-write, s3-read, dynamodb-read, sqs-consume]
deniedServicePrefixes: [bedrock, bedrock-agentcore, sagemaker, ses, sesv2, iam, organizations, aws-marketplace, secretsmanager, kms, sts]
---
# Workload permissions boundary

Every ACP-managed workload role is created with this boundary. The boundary is a **ceiling**: it allows only the
ACP agent API, logging/tracing and bounded read-only data access. It explicitly denies direct model inference
(including streaming, asynchronous and batch paths), SES, IAM and role assumption, secrets, KMS and marketplace
actions.

`sts` is denied to prevent assuming other roles. Agents receive their own role credentials from the Lambda runtime.
