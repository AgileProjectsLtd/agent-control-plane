# Roadmap

This public roadmap describes direction, not commitments. Items move when maintainers have capacity and evidence.

## V1 (current, pre-release)
The V1 scope in [`SPECIFICATION.md`](SPECIFICATION.md) §1.2. Progress, including what has and has not been verified on
AWS, is in [`IMPLEMENTATION_STATUS.md`](IMPLEMENTATION_STATUS.md). Release blockers before a first stable release:
real-AWS validation of installation, identity and non-bypass controls, upgrade/backup/restore, and the open owner decisions
listed there.

## V1.1 (planned)
Additional safe connector adapters; deeper AgentCore Gateway/Runtime integration; OIDC/SAML federation; streaming
inference; improved pricing reconciliation; richer model cards; GitOps synchronisation; policy impact simulation; a scoped
write capability for agent-owned state; verified non-Lambda runtimes; portable CloudFormation quick-create launch once
tested in a fresh account.

## V2 (exploratory)
Advanced evaluation, comparison and canary release; stronger isolated execution accounts; reusable agent patterns;
portfolio-level aggregate reporting without underlying sensitive data; multi-provider inference; richer FinOps
recommendations.

## Out of scope
An agent runner or workflow engine, multi-cloud implementation, universal SaaS interception, a proprietary hosted ACP,
custom BI, automated model optimisation. No future feature may weaken deterministic enforcement or require a central
project-operated service.
