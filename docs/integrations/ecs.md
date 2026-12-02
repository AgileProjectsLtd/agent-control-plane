# Amazon ECS integration

ECS tasks can call the ACP agent API with SigV4 using their task role. V1 provides this as an **integration recipe
only**; it is not a verified runtime.

- Use a dedicated task role per agent stage and bind it with `POST /api/v1/agents/{id}/bindings`
  (`kind: workload`, which adopts the role for verification).
- The compiled ACP workload role trusts only `lambda.amazonaws.com`; for ECS you must supply a task role whose
  trust is `ecs-tasks.amazonaws.com` and review it yourself. Coverage will be shown as `integrated` until a verified
  ECS profile exists.
- Deployment verification (code hash attestation) is implemented for Lambda only; ECS release linkage is shown as
  unverified.
