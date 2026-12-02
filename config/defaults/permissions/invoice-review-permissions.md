---
kind: AgentPermissions
schemaVersion: 1
id: invoice-review-permissions
agentId: invoice-review
grants: []
mediated: [model.invoke, tool.invoke]
prohibited: [direct-bedrock-inference, direct-email, system-of-record-write]
---
# Invoice Review Agent permissions

The reference agent needs no direct AWS data access. Model inference and tools are **mediated** through the ACP
gateway. Direct read-only access (for example `s3-read` on a specific bucket ARN) can be granted per stage here.
