# Coverage and limits

ACP reports **what it can evidence**, per agent and per capability. It does not claim blanket compliance.

## Enforcement profiles (`accessProfile` in the Agent Card)

| Profile | What is enforced | What is not |
|---|---|---|
| `registered` | Metadata, ownership and self-reported telemetry. Gateway decisions apply to requests that go through the gateway. | No hard control is claimed. The workload may hold other credentials. |
| `iam-managed` (default) | A scoped workload role per stage with the ACP permissions boundary, verified by observation. Explicit denies for direct Bedrock inference (including streaming, asynchronous and batch paths), IAM and role assumption, SES, ACP tables and secrets. Mediated capabilities (models, tools) go through the gateway. | Network egress to non-AWS endpoints is **not** prevented. IAM controls AWS resource access, not arbitrary outbound traffic. |
| `restricted-network` | Intended for IAM-managed plus private networking and controlled egress. | V1 does not collect egress evidence automatically, so ACP does not claim network non-bypass for any agent. |

## Coverage levels (shown on every Agent Card)

| Level | Meaning |
|---|---|
| `managed` | Gateway-observed requests **and** verified IAM enforcement (observed role in sync with the compiled desired state, observed by the real AWS IAM controller). |
| `integrated` | Requests flow through the gateway, but alternative paths may exist (IAM not verified, or `registered` profile). |
| `observed` | Only telemetry (run registration) has been seen. |
| `unverified` | No successful integration evidence. |

Coverage is tracked separately for model calls, tool calls, approvals and telemetry, with the last verification time
and evidence type. When the simulated IAM controller is used (local demo and tests) coverage never reaches
`managed`, and the Agent Card states that the evidence is simulated.

The organisation-wide coverage metric uses the **registered estate** as its denominator. ACP does not discover
unregistered workloads, so "100% coverage" never means every agent in your account.

## IAM verification and drift

Desired state (compiled from `permissions-boundary.md` and per-agent `permissions/*.md`) is compared with the
observed role: trust policy, permissions boundary, inline policies, attached managed policies, ownership tags and the
role's unique ID. Findings such as a removed boundary, an extra attached policy or a deleted-and-recreated role are
**critical**: they block new mediated authorisations for that agent stage until reconciled. Reconciliation is
report-first; ACP repairs only ACP-owned roles through an explicit, audited apply.

IAM changes propagate eventually. A newly applied role is pending verification until observed. Access Analyzer and
policy simulation are useful signals but do not replace negative tests performed under the actual workload role.

## Things ACP does not guarantee

- Termination of in-flight external work, or reversal of an action already dispatched to an external system.
  Suspension stops **new** controlled actions and pending approvals only.
- Exactly-once external delivery. When an outcome is ambiguous (for example a timeout after sending), ACP records
  `outcome_unknown`, retains any budget reservation and requires operator reconciliation instead of retrying.
- Agreement between estimated model cost and your AWS bill. Costs are usage × configured prices unless reconciled.
- Control over privileged AWS administrators or workloads that are not registered.
- Version attestation from self-reported versions. Production version enforcement relies on an exclusive, verified
  production binding and your deployment controls.
- Zero-downtime releases. Mediated calls are blocked while a new production binding is verified.
