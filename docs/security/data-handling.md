# Data handling

- **Your account, your data.** All customer data stays in your AWS account. There is no telemetry or phone-home to
  the project and no required external service after installation.
- **No prompt or response persistence by default.** The model gateway records operational metadata only: model,
  token counts, latency, cost, provider request ID and status. Idempotent replays of a model call return metadata
  without the original output.
- **Approval payloads are the exception.** An approver must see the exact action, so the action parameters are
  stored in the approvals table with restricted access and removed after the configured retention.
- **Synthetic fixtures only by default.** The demo and sandbox fixtures contain no personal, financial or customer
  data.

## Retention defaults (configurable in `deployment.md`)

| Data | Default |
|---|---|
| CloudWatch logs | 30 days |
| Run summaries and actions | 90 days minimum |
| Temporary payloads (idempotency records) | 7 days |
| Approval payloads | 30 days after the approval closes |
| Audit metadata | 365 days minimum |
| Active release and configuration history | Retained for verification |

DynamoDB TTL deletion is asynchronous; it is not an exact deletion deadline. Backups and archives follow their own
retention, which you control.

## Encryption

AWS-managed encryption at rest is used by default; a customer-managed KMS key is optional where supported.
Configuration buckets are private with public access blocked and versioning enabled.

## Region and routing

You choose the region. Cross-region inference is denied by default; enabling it requires disclosed destination
regions and a policy change. You remain responsible for determining the suitability of models, regions and
retention for your obligations.
