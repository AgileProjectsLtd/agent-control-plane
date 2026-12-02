# Permissions and IAM

Two documents define what an agent workload's AWS role may do. ACP compiles them into validated IAM documents;
user-supplied IAM JSON is never accepted.

## Permissions boundary (`permissions-boundary.md`)

```yaml
kind: PermissionsBoundary
schemaVersion: 1
id: workload-boundary
allowedCapabilities: [acp-agent-api, logs-write, xray-write, s3-read, dynamodb-read, sqs-consume]
deniedServicePrefixes: [bedrock, bedrock-agentcore, sagemaker, ses, sesv2, iam, organizations, aws-marketplace, secretsmanager, kms, sts]
```

The boundary is a ceiling for every ACP-managed workload role. `acp-agent-api` is mandatory.

## Agent permissions (`permissions/<id>.md`)

```yaml
kind: AgentPermissions
schemaVersion: 1
id: invoice-review-permissions
agentId: invoice-review
grants:
  - capability: s3-read
    mode: direct
    resources: [arn:aws:s3:::customer-invoices]
    stages: [production]
mediated: [model.invoke, tool.invoke]
prohibited: [direct-bedrock-inference, direct-email, system-of-record-write]
```

Direct grants are limited to `s3-read`, `dynamodb-read` and `sqs-consume` on exact ARNs (wildcards, other
partitions, ACP's own tables/buckets/queues and capabilities beyond the boundary are rejected).

## Compiled workload role

- Name `acp-<installation>-<agentId>-<sbx|prod>` (deterministically shortened to 64 characters), path
  `/acp/<installation>/workloads/`, ownership tags `acp:installation`, `acp:agent-id`, `acp:stage`, `acp:managed`.
- Trust: `lambda.amazonaws.com` only, conditioned on your account (`aws:SourceAccount`). Lambda is the V1 verified
  reference runtime; other runtimes are integration recipes.
- Allows: `execute-api:Invoke` on the ACP agent API only, the function's own log groups, and the compiled grants.
- Explicit denies: Bedrock inference including streaming, asynchronous, batch, agents and flows; SageMaker endpoint
  invocation; IAM, role assumption, Organizations, Marketplace, SES; changes to its own Lambda code, aliases or
  invocation of other functions; KMS decrypt; ACP DynamoDB tables, buckets, queues and secrets.

Note: denying `kms:Decrypt` means S3 objects encrypted with customer-managed KMS keys cannot be read through a
direct `s3-read` grant in V1.

## Apply, adopt, reconcile

- `POST /api/v1/agents/{id}/permissions/apply` with `{stage, mode: create}` asks the scoped IAM controller to
  create or update the ACP-owned role, then binds it to the agent stage.
- `{mode: adopt, roleArn}` binds an existing customer role for verification only; ACP never modifies it.
- `POST /api/v1/agents/{id}/permissions/reconcile` observes actual IAM and records drift without changing anything.
- `GET /api/v1/agents/{id}/permissions` shows desired and observed state, binding, drift findings and coverage.

The IAM controller is scoped to ACP-owned role paths and tags, requires the boundary on creation and cannot modify
itself. Deployment identities for your pipelines should receive `iam:PassRole` only for the exact workload role,
conditioned on `iam:PassedToService: lambda.amazonaws.com`.
