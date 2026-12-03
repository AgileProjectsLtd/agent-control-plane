---
kind: AgentPermissions
schemaVersion: 1
id: invoice-review-permissions
agentId: invoice-review
grants: []
mediated: [model.invoke, tool.invoke]
prohibited: [unapproved-model-inference, direct-email, system-of-record-write]
---
# Invoice Review Agent permissions

The reference agent needs no direct AWS data access. Tools are **mediated** through the ACP tool gateway. The agent
calls its approved Bedrock models itself, under an ACP model permit; IAM allows only those models. Direct read-only access (for example `s3-read` on a specific bucket ARN) can be granted per stage here.
