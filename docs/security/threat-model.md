# Threat model

This page summarises the threats Agent Control Plane is designed to mitigate and the controls in V1. It is not a
certification and does not imply compliance with any standard.

| Threat | Mitigation in ACP |
|---|---|
| Prompt injection or hostile agent output | Model output is untrusted. Grants and policies are deterministic and typed; tool inputs are schema-validated; models never make authorisation decisions; the gateway never executes model-suggested actions automatically |
| Agent or stage spoofing | SigV4 workload authentication; exact role-to-binding mapping; agent ID and stage derived on the server; role unique ID checked to detect delete-and-recreate; forged headers and body fields are ignored |
| Gateway bypass | Scoped workload IAM with explicit denies for direct inference, SES, escalation and ACP state; drift detection; coverage labels that never overclaim |
| Approval tampering or replay | Canonical payload hash bound to the approval; approver must submit the hash they reviewed; single-use conditional transitions; expiry; policy recheck at decision and before dispatch |
| Privilege escalation and IDOR | Server-side RBAC with business-unit and ownership scopes on every object; separate human and machine routes; out-of-scope objects return 404 |
| Policy tampering | Immutable revisions, conditional manifest activation with expected revision, audit of before/after hashes, configuration writes only through the control API |
| Sandbox escape | ACP runs no agent code; sandbox tools are fixture-backed; real side-effect adapters are unavailable in sandbox by schema and by invariant; stage-scoped identities |
| Secret leakage | Credentials only in AWS managed services, never in Markdown; structured log redaction of prompt, content and credential fields |
| SSRF and exfiltration | No arbitrary URL or HTTP tool; fixed adapters; recipient allowlists |
| Runaway spend | Atomic worst-case reservations, per-run and concurrency limits, suspension |
| Duplicate delivery | Idempotency keys scoped to agent, stage, route and payload; transactional outbox; conservative `outcome_unknown` handling |
| Audit alteration | Append-only audit writes (conditional puts), no delete through the application |
| Dependency compromise | Pinned exact versions and a lockfile; SBOM and provenance planned for releases |
| Web injection | Escaped Markdown rendering (no raw HTML), strict CORS, CSP on the public site, CSV formula neutralisation |
| Denial of service | Request size limits, page size limits, API throttling and concurrency ceilings |

## Out of scope

- Privileged AWS administrators can alter or delete resources; ACP cannot prevent this. Use CloudTrail and account
  governance (for example SCPs) where appropriate.
- Unregistered workloads are not discovered or controlled.
- In-flight external effects cannot be cancelled.

## Platform invariants

Authentication, stage isolation, audit, approval binding and suspension are enforced in code and cannot be removed
by editing Markdown.
