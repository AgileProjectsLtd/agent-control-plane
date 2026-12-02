# Amazon ECS — integration recipe only, not verified

ECS tasks can call ACP with the SDK using their **task role** credentials.

- Bind the task role as the workload role (`bindings` with `kind: workload`, adopt mode). ACP's V1 compiler emits
  Lambda trust policies, so an ECS task role (trusting `ecs-tasks.amazonaws.com`) will show a trust-policy drift
  finding until an ECS trust template is added; treat coverage as **integrated** rather than **managed**.
- Attach the ACP workload permissions boundary to the task role and do not grant Bedrock inference permissions.
- Release verification (code hash, role) is implemented for Lambda only; for ECS the release linkage is displayed as
  unverified. Use immutable image digests in your task definitions and record them as the release `artifactDigest`.
- Restrict `iam:PassRole` for `ecs.amazonaws.com`/`ecs-tasks.amazonaws.com` to the bound role in your deployment identity.

This recipe has not been tested against AWS.
