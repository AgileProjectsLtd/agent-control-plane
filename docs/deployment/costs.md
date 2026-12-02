# AWS costs

You pay AWS directly for the resources in your account. There is no Agent Control Plane subscription, licence server
or project-operated service.

ACP does not promise a fixed monthly cost. The main cost drivers are:

| Driver | Notes |
|---|---|
| Model inference (Amazon Bedrock) | Usually the largest cost at meaningful usage; attributed per agent by ACP |
| Lambda | Requests and duration per controlled request, API call and scheduled job |
| API Gateway | HTTP API requests |
| DynamoDB | On-demand reads/writes, storage, point-in-time recovery and backups |
| S3 and CloudFront | Console assets, configuration revisions, data transfer |
| Cognito | Monthly active users and MFA |
| CloudWatch | Logs, metrics and alarms (bounded retention) |
| SQS and EventBridge Scheduler | Approval dispatch, telemetry, scheduled maintenance |
| Optional: SES, Secrets Manager, KMS customer-managed keys, private networking | Can materially increase idle cost |

The baseline avoids always-on RDS or ECS, NAT gateways and dedicated clusters, so idle cost is driven mainly by
scheduled jobs, logs and storage.

Use the [AWS Pricing Calculator](https://calculator.aws/) with your region and expected usage. Verified worked
examples (idle, 10 agents, 100 agents) with dated AWS rates are **not yet published**; they will be added once
measured in a deployed environment. ACP's dashboards show model inference cost separately from infrastructure cost,
and label all figures as estimates unless reconciled with your bill.

AWS Budgets can alert on account spend but is not an enforcement mechanism. ACP's own budgets are application-level
admission limits for controlled model requests (see [budgets](../configuration/budgets.md)).

All resources are tagged `Project=AgentControlPlane`, `Installation`, `Environment` and `ManagedBy`. Activating cost
allocation tags is your decision.
