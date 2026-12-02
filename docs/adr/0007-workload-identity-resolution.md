# ADR 0007 — Workload identity resolution

**Status:** Accepted (requires live AWS verification: NOT_RUN)

## Decision
`/agent/v1/*` and `/deploy/v1/*` use API Gateway HTTP API `AWS_IAM` authorisation. The handler reads only
`requestContext.authorizer.iam` (never headers). `userArn` must be an STS assumed-role session ARN
`arn:<partition>:sts::<account>:assumed-role/<roleName>/<session>`. Because assumed-role ARNs drop the IAM role path,
bindings are keyed by `<account>#<roleName>` (IAM role names are unique per account regardless of path). The role's
unique ID (`AROA…`), taken from the caller ID prefix, is recorded at binding/verification time and must match on every
request; a mismatch (role deleted and recreated) is denied with `principal_id_mismatch`.

A role can be bound to exactly one agent and stage; each agent stage has at most one active workload binding (enforced
transactionally with a per-stage lock item). Workload and deployer roles share the binding namespace, so one role cannot
be both.

## Verification needed
The exact HTTP API IAM request-context fields (`userArn`, `userId`/`callerId`, `accountId`) must be confirmed against
AWS in a disposable account (spec §6.2). If a stable binding cannot be resolved, switch to a Lambda authorizer that
performs the same canonicalisation.
