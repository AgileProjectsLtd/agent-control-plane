# Implementation status

**Version:** 0.1.0 (unreleased, no release published) · **Date:** 2 December 2026

This report distinguishes three kinds of evidence:

- **PASS (local)** — automated test executed in this repository against the in-memory store and simulated AWS adapters,
  or against the DynamoDB command emulator. Not evidence of AWS behaviour.
- **PASS (static)** — verified by build, CDK synthesis or CDK template assertions without deploying.
- **NOT_RUN** — requires a real AWS account, operator credentials or a published repository. Nothing in this repository
  has been deployed to AWS, published to GitHub or npm, or changed in DNS.

No AWS credentials were available while building. **The release-blocking AWS acceptance tests (A01, A07 live, A24,
A27, A32–A38) have not been executed.** The project must not be described as production-ready until they pass.

## Commands executed (clean results)

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` | OK (lockfile committed) |
| `pnpm lint` | 0 problems |
| `pnpm typecheck` | 0 errors |
| `node scripts/security/secret-scan.mjs` (tracked files; `--history` for Git history) | 0 findings |
| `pnpm test` | 20 files, **224 tests passed** (unit, integration, security, repository hygiene, docs links, AWS adapters on emulator, Lambda adapters, CDK assertions, SDK, CLI, release verification) |
| `pnpm build` | 14 Lambda bundles (+ SHA-256 manifest) and console SPA |
| `pnpm synth` | Foundation, Console, Application stacks synthesised offline |
| `pnpm test:e2e` (`playwright test --config tests/e2e/playwright.config.ts --trace off`) | **15 passed** against the local demo server |
| `pnpm licenses list --prod --json` + `scripts/security/licence-check.mjs` | 77 production packages, all permissive |
| `pnpm ac release --version 0.1.0-rc.0` then `pnpm ac verify-release` | candidate built and self-verified locally (not published) |
| `pnpm validate-config` | 14 documents + 1 card template valid (1 expected warning: budgets not yet confirmed) |
| `pnpm generate` | no drift (also enforced by a test) |
| `npx tsx scripts/local/perf.ts` | local overhead measured (below) |

## What is implemented

| Area | State |
|---|---|
| Repository tooling; CI (`ci.yml`), scheduled security scan (`security-scan.yml`) and candidate build (`build-candidate.yml`), actions pinned to commit SHAs, read-only tokens, no cloud credentials | Implemented; **workflows not yet run on GitHub** |
| Release candidate tooling: manifest contract, deterministic archives, CycloneDX SBOM, licence inventory, `verify-release` | Implemented; tested locally; provenance attestation only runs on GitHub (**NOT_RUN**) |
| Open-source readiness: Apache-2.0 (verbatim), NOTICE, THIRD_PARTY_NOTICES, TRADEMARKS, GOVERNANCE, DCO in CONTRIBUTING, templates, SPECIFICATION.md | Implemented; copyright holder, maintainers and security/conduct contacts are **placeholders (launch blockers)** |
| Contracts: vocabularies, 13 JSON Schemas, generated types, route table (66 routes), OpenAPI 3.1 | Implemented, drift-tested |
| Markdown configuration: safe parser, schema/semantic/snapshot validation, immutable revisions, manifest activation, diff, impact, export/import | Implemented, tested |
| Policy engine (layering, ceiling, fail-safe unknowns, exceptions, invariants) | Implemented, tested |
| Registry, Agent Cards, bindings (one role ↔ one agent stage), coverage levels | Implemented, tested |
| Workload identity from API Gateway IAM context with role unique-ID check | Implemented; request-context fields **NOT_RUN** on AWS |
| Model gateway (Bedrock Converse adapter, synthetic demo provider, preflight via metadata APIs) | Implemented; live Bedrock **NOT_RUN** |
| Tool gateway (fixture read, draft outbox, simulated email, SES email) | Implemented; SES **NOT_RUN** |
| Budgets (worst-case reservations, settlement, ambiguity), per-run limits, concurrency slots | Implemented, tested incl. concurrency |
| Approvals (exact payload hash, SoD, expiry, outbox dispatch, recheck, maintenance) | Implemented, tested |
| Runs, heartbeats, telemetry ingestion, outcomes, stale detection | Implemented, tested |
| Releases: versions, external test manifest, evaluation evidence, submit, independent approval, deployment evidence with Lambda verification, activation, rollback authorisation, withdraw | Implemented, tested (verification against simulated Lambda) |
| Suspension / resume / retire / bulk suspend | Implemented, tested |
| IAM compiler, AWS IAM controller Lambda (path/boundary/ownership scoped), reconciliation and drift | Implemented; tested with simulated controller and mocked SDK; **NOT_RUN** on AWS |
| Benefits and Finance validation; usage ledger; daily rollups; four dashboards; drill-down; CSV export (formula-injection safe); audit list/export | Implemented, tested |
| User administration (Cognito), setup wizard state, health | Implemented; Cognito **NOT_RUN** |
| AWS adapters (DynamoDB, S3, Bedrock, SES, SQS, Lambda, Cognito, IAM) | Implemented; DynamoDB store tested on dynalite + transaction emulator |
| Lambda handlers (9 services + ops, seed custom resource, IAM controller, schedulers, SQS consumers) | Implemented, adapter-tested |
| CDK: foundation (8 tables, config bucket, Cognito), console (S3 + CloudFront OAC + headers), application (HTTP API JWT/IAM, Lambdas, queues + DLQs, schedules, boundary) | Synthesises; least-privilege assertions pass; **not deployed** |
| Console SPA (all §12 sections, PKCE sign-in, local identity switcher) | Implemented; E2E against local server; Cognito sign-in **NOT_RUN** |
| Product documentation (`docs/`, canonical) | Written; relative links tested. The project website that renders it is maintained separately and is not part of this repository. |
| SDK (`@acp/sdk-js`) incl. deployment client | Implemented, tested against the in-process API; real SigV4 against API Gateway **NOT_RUN** |
| Operator CLI `pnpm ac` (install, upgrade, doctor, backup, restore, uninstall, export, import, validate, release) | Implemented with unit tests; every AWS path **NOT_RUN** |
| Example Invoice Review agent with its own CDK app; external SDK and AgentCore examples; Lambda/ECS/AgentCore/GitHub Actions recipes | Implemented; deployment **NOT_RUN**; ECS and AgentCore labelled unverified |
| Release workflow (archive, SHA256SUMS, CycloneDX SBOM, provenance) | Skeleton; **NOT_RUN** |
| Portable CloudFormation one-click launch | Design notes only (`infra/release/README.md`); launch button hidden on the site |

## Acceptance matrix (spec §15.2)

| ID | Status | Evidence / notes |
|---|---|---|
| A01 | NOT_RUN | Fresh AWS install. Stacks synthesise; installer implemented. |
| A02 | PASS (local) / NOT_RUN (AWS) | Demo labelled; synthetic model only in demo mode; live inference blocked until preflight, pricing and budget confirmation (`modelApproval`). |
| A03 | PASS (local, emulator) | Re-seed inserts only missing defaults; customer edits preserved. |
| A04 | PASS (local) | E2E role views + API 403 for other dashboards. |
| A05 | PASS (local) | Duplicate IDs 409; unknown owners 422; release requires both owners. |
| A06 | PASS (local) / NOT_RUN (AWS) | Unregistered role denied, forged headers ignored, cross-stage access 404, recreated role denied. Real HTTP API IAM context unverified (ADR 0007). |
| A07 | PASS (local) / NOT_RUN (AWS) | Disallowed/disabled model blocked before any provider call. Live Bedrock invocation not run. |
| A08 | PASS (local) | Unknown origin denied by `notIn` jurisdiction policy. |
| A09 | PASS (local) | Record write denied, no execution; fixture read allowed. |
| A10 | PASS (local) | Real email in sandbox rejected at config validation and by runtime invariant; nothing sent. |
| A11 | PASS (local) | Payload mismatch, self-approval, admin approval, duplicate decision and expiry rejected; changed payload creates new request. |
| A12 | PASS (local) | Suspension cancels pending approvals; newly activated deny cancels approved dispatch. |
| A13 | PASS (local, emulator) | 40 (in-memory) / 12 (DynamoDB emulator) concurrent reservations never exceed the limit; idempotent settle/release. Real DynamoDB NOT_RUN. |
| A14 | PASS (local) | Provider timeout → `outcome_unknown`, reservation retained, replay does not call provider; stuck dispatch → `outcome_unknown`. |
| A15 | PASS (local) | Invalid Markdown, duplicate keys, unknown fields/rules and dangling references cannot activate (API + E2E). |
| A16 | PASS (local) | Expected-revision conflict 409; audit holds before/after hashes. |
| A17 | PASS (local) | Draft card edit does not change the active release; owners cannot approve. |
| A18 | PASS (local) | Failed evaluation blocks submit; rollback revalidates and needs fresh evidence. |
| A19 | PASS (local, emulator) | Duplicate dispatch deliveries execute once; telemetry deduplicated. |
| A20 | PASS (local) | Rollups reconcile with the usage ledger; unverified benefit/ROI shown as N/A. |
| A21 | PASS (local) | Finance validation with SoD; capacity hours not counted as cash. |
| A22 | PASS (local) | Cross-agent, cross-stage, cross-unit and owner-scope IDOR attempts fail; store dump and logs contain no prompts or model output. |
| A23 | PASS (local) | Registered/observed agents never shown as managed; simulated IAM never yields managed. |
| A24 | NOT_RUN | Backup/restore/upgrade/uninstall implemented with unit tests; needs disposable account. |
| A25 | PASS (static, docs) | Docs links valid; no fabricated claims; source install documented. Website build is outside this repository. |
| A26 | PASS (local, emulator) | Storage unavailable → 503, no provider call. |
| A27 | PARTIAL | Local overhead only (below). AWS load test, alarms test and region cost estimate NOT_RUN. |
| A28 | N/A | One-click launch not advertised (hidden). |
| A29 | PASS (local) | Suspension blocks new dispatch; UI and API explain in-flight limits. |
| A30 | PARTIAL | Source, lockfile, licence, status, SBOM and manifest produced locally by `pnpm ac release`; GitHub provenance attestation NOT_RUN. |
| A31 | PASS (static) | CDK assertions: no ECS/Batch/Step Functions/CodeBuild/EC2, no agent deploy permissions. Example stack is a separate app (removal NOT_RUN). |
| A32 | NOT_RUN | Compiled roles explicitly deny direct Bedrock incl. streaming/async/batch (PASS static); live negative test required. |
| A33 | NOT_RUN | Deny statements for IAM, STS assume, ACP tables, secrets, SES compiled and asserted; live negative tests required. |
| A34 | NOT_RUN | Scoped PassRole snippet provided; live negative test required. |
| A35 | PASS (local) / NOT_RUN (AWS) | Tampering, extra policies and role recreation detected; critical drift blocks calls (simulated controller). |
| A36 | PASS (local) / NOT_RUN (AWS) | Sandbox identity cannot act as production; sandbox deployer cannot submit production evidence. |
| A37 | PASS (local) / NOT_RUN (AWS) | Modified digest not verified; activation refused; rollback needs redeploy evidence. Real `GetFunction` not run. |
| A38 | NOT_RUN | Requires a live workload without the SDK. |
| A39 | PASS (local) | `networkNonBypass` is always `not_claimed`; restricted-network profile makes no egress claim. |
| A40 | PASS (local) | Suspension notice states no termination or reversal. |

## Repository hygiene checks (public)

| Check | Status |
|---|---|
| Public build/test without any private code or credentials | PASS (clean checkout, frozen install, lint, typecheck, test, build, synth) |
| No references to private repositories or local paths; no website source; npm registry only | PASS (`tests/security/repository-hygiene.test.ts`) |
| Workflows: no `pull_request_target`, read-only token, SHA-pinned actions, no secrets/cloud credentials on PRs, no input interpolation in scripts, no publishing | PASS (static test); workflows not yet executed on GitHub |
| Tampered or extra release artifact fails verification | PASS (`scripts/test/release.test.ts`) |
| No runner primitives (process spawning, code evaluation, task/function creation) in core or services | PASS (static test) |
| Secret/privacy/branding scan of tracked files and history | PASS (0 findings) |

## Measured results

Local only (`scripts/local/perf.ts`, in-process, in-memory store, Node 22) — **not an AWS measurement**:
policy evaluation p95 0.003 ms; gateway model request (synthetic provider) p95 0.88 ms; tool request p95 0.67 ms; about
24 store operations per gateway request. On DynamoDB those operations dominate latency and cost; the 300 ms p95 decision
target (spec §14.2) must be measured on AWS.

## Known limitations and open issues

1. **Agent state writes.** Workload roles may only read AWS resources (`s3-read`, `dynamodb-read`, `sqs-consume`). The
   reference agent's durable-resume table therefore needs a write capability for app-owned resources that V1 does not
   compile. Decision needed: add a scoped `dynamodb-write-own` capability, or document a separate state role.
2. **Lambda-only trust.** The compiler emits Lambda service trust; adopted ECS/AgentCore roles report trust drift.
3. **Production role before approval.** The approved manifest binds the production workload role; bind it before
   approving, or the deployer is told to obtain re-approval.
4. **Candidate registration is human-only.** `POST /api/v1/agents/{id}/versions` requires a signed-in user; the spec
   allows CI to register candidates. A deployer route can be added.
5. **KMS.** Workload roles deny `kms:Decrypt`, so `s3-read` cannot read SSE-KMS (customer key) objects.
6. **Cross-account workloads** are not supported (HTTP API has no resource policies).
7. **Config bucket immutability** relies on an `s3:if-none-match` bucket-policy condition that must be verified on AWS;
   if unsupported, it would block configuration writes.
8. **Store operations per request** (~24) — optimise (batching, caching immutable-by-hash items) after AWS measurement.
9. **Aggregation** recomputes today and yesterday from source events (ADR 0010); larger estates need incremental rollups.
10. **`existingUserPoolId`** is rejected rather than implemented. **Reserved concurrency and API alarms** are not set.
11. **CI actions** are pinned to commit SHAs of their latest releases at the time of writing; maintainers must review
    those versions before enabling the workflows.
12. **Console** is covered by E2E only (no unit tests); Cognito hosted-UI sign-in untested.
13. Default CDK bootstrap roles can pass any role; ACP documents a restricted bootstrap but cannot enforce it.

## Owner decisions outstanding before publication

Copyright holder and year (`NOTICE`); maintainers (`GOVERNANCE.md`); security and conduct contacts (`SECURITY.md`,
`CODE_OF_CONDUCT.md`); confirmation of rights to publish the code; npm package namespace (`@acp/*` placeholder, ADR 0014);
DCO handling for the initial import commit; first supported region(s) and model(s) with verified pricing; default trial
budgets and retention; whether one-click distribution is required for the first release; item 1 above.

## Next actions

1. Resolve the owner decisions above; review pinned workflow actions; enable CI.
2. In a disposable AWS account: `pnpm ac install`, then run A01, A02, A06, A07, A24, A27 and A32–A38 with recorded evidence.
3. Verify the HTTP API IAM request context, the S3 conditional-write policy and Cognito PKCE sign-in.
4. Resolve limitations 1, 3 and 4; pin CI actions; produce SBOM and provenance.
