# Changelog

All notable changes are documented here. Versions follow semantic versioning once 1.0.0 is released.

## [Unreleased]
### Added
- Monorepo foundations: contracts (JSON Schemas, generated types, OpenAPI 3.1), safe Markdown configuration parsing and
  validation, deterministic policy engine, metrics, IAM policy compiler and drift detection.
- Core services: agent registry and Agent Cards, bindings and coverage, release governance with external evaluation and
  deployment evidence, model and tool gateways, budgets and reservations, approvals with outbox dispatch, run telemetry,
  benefits, aggregation and dashboards, audit.
- Acceptance and security test suites executed locally against simulated AWS adapters.
- Console, AWS adapters and Lambda services, CDK stacks, operator CLI, SDK, example agents and integration recipes.
- Release candidate tooling (`pnpm ac release`, `pnpm ac verify-release`) with a manifest contract, CycloneDX SBOM and
  provenance attestation in `build-candidate.yml`.
- Open-source readiness documents, DCO-based contribution process, SHA-pinned least-privilege workflows, secret and
  licence scanning.
### Changed
- The project website and official release operations are maintained outside this repository (ADR 0015).
- See `IMPLEMENTATION_STATUS.md` for what has and has not been verified on AWS.
- Brand palette: the logo, icons and console now use ink, cobalt and sky in place of navy, slate and teal
  (`brand/palette.json`). Text contrast stays at WCAG AA in light and dark.
