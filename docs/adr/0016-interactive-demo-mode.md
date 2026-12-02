# ADR 0016 — Interactive demo mode (opt-in, workspace-scoped, external scenario driver)

**Status:** Accepted (December 2026). Implements the interactive public demo addendum.

## Context
The addendum asks for an anonymous "Try it out" experience using the real console and domain logic, with a fictional
enterprise, simulated external agents and per-visitor isolation, without turning ACP into an agent runner or a public
multi-tenant SaaS, and without changing normal customer installations.

## Decision
1. **Separate, opt-in entry point.** `packages/demo` exposes `createDemoApp`, deployed only in a dedicated demo stack. Demo
   routes (`/demo/v1/*`) live in `DEMO_ROUTES`, deliberately outside the canonical `ROUTES`, so customer stacks never create
   anonymous, session or role-switching endpoints. In demo mode `/agent/v1` and `/deploy/v1` do not exist.
2. **Same product code.** `/api/v1/*` in demo mode is served by the unchanged core router, handlers, RBAC, policy engine,
   metrics and console build. Only the request context differs: storage scope, virtual clock and synthetic providers.
3. **Isolation in the storage layer.** `ScopedTableStore` prefixes every partition key and index key with
   `WS#<workspace>#<generation>#`, strips it on read, rejects foreign pagination cursors, and caps every item's TTL at the
   workspace lifetime; `ScopedBlobStore` prefixes object keys. Because all core services use the `TableStore` port, every
   path (queries, conditional writes, transactions, exports, aggregates, audit) is scoped without per-service changes.
   Shared baseline data is copied into the workspace on creation (no shared mutable state).
4. **Sessions.** Opaque 256-bit token in an HttpOnly, SameSite=Strict, Secure cookie; SHA-256 stored server-side; CSRF
   token required on every mutation; exact allowed origins; workspace and role resolved server-side on every request;
   inactivity (30 min) and absolute (2 h) expiry enforced on read and write; global admission and active-workspace slots;
   per-workspace rate limits; operator kill switch. Role switching is limited to four fixed fictional users
   (`demo-ceo|cfo|cto|compliance`) and audited. No visitor can hold administrator permissions.
5. **External scenario driver, not a runner.** The driver produces synthetic requests from seeded scenario profiles through
   the real run, gateway, policy, budget and approval services, using deterministic idempotency keys. It executes no code,
   prompts or workflows. Time advances only on bounded server-timed ticks requested by a visible, playing browser (capped
   catch-up, capped events per tick and per workspace, per-workspace lease); there are no background processes.
6. **Synthetic adapters only.** Demo contexts contain only the synthetic model provider, workspace-local `synthetic-read`
   and `synthetic-write` tool adapters, simulated email, a fictional directory and simulated, labelled IAM and deployment
   verifiers. These adapters are rejected by configuration validation unless `deployment.demoMode: true`.
7. **Baseline through real services.** The fictional enterprise (16 agents) is built by driving the real services with a
   fixed virtual epoch: configuration seeding, registration, bindings, governed releases (evaluation → independent approval →
   simulated deployment verification → activation), 30 days of imported history (`importDailySummary`, which writes to the
   usage ledger and run partitions so dashboards reconcile), benefits and pending approvals.

## Consistency review of the existing architecture (and how each item was aligned)

| # | Existing V1 behaviour | Addendum expectation | Resolution |
|---|---|---|---|
| 1 | Single-tenant data model | Per-visitor isolated workspaces on shared infrastructure | Aligned without core changes: scoped storage port (decision 3). Customer installations remain single-tenant. |
| 2 | Human API requires Cognito JWT | Anonymous visitor, server-side role | Demo-only entry point maps the session to fixed fictional users' claims (decision 4); production is unchanged. |
| 3 | Compliance could not decide tool approvals; CTO could not edit the model allowlist | Role/action table shared by product and demo | **Product changed:** Compliance group is bound to the `approver` role; new `config.activate.models` for the CTO. |
| 4 | Fixed tool adapters (fixture, draft, simulated email, SES) | CRM/ERP/ticket reads and writes on mock state | **Product changed:** demo-only `synthetic-read` / `synthetic-write` adapters with workspace-local state. |
| 5 | No telemetry import | 30-day history seeded through canonical ledger | **Product changed:** `importDailySummary` (V1 SHOULD "telemetry import"). |
| 6 | Benefits: claimed and validated only; revenue uplift gross | Claimed / validated / realised; margin-adjusted revenue; working capital not P&L | **Product changed:** `realised` state and `realised_benefit_usd`; `marginPercent` required for revenue uplift; working capital non-cash unless converted. |
| 7 | Release activation requires verified AWS deployment evidence | Simulated promotion, explicitly labelled | **Product changed:** `verificationMethod: 'simulated'`, accepted only in local or demo installations. |
| 8 | Real-time clock everywhere | Simulated clock with play/pause/speed | Per-workspace virtual clock injected through the existing `Clock` port. Session expiry uses real time. |
| 9 | Installation status lacked source commit | Show release version and commit | `InstallationStatus.sourceCommit` and `demo`. |
| 10 | Website "demo" was optional/static (migration instructions §6–7) | Interactive demo is a P0 launch requirement with a primary CTA | Superseded as instructed; website CTA lives in the private operations repository. |

Unchanged and consistent: deny > require_approval > allow precedence; enterprise ceiling; approval single use and payload
binding; budget reservations; no agent runner; coverage never "managed" without real IAM evidence.

## Gap matrix (addendum §11 acceptance)

| Requirement | Status | Evidence |
|---|---|---|
| Anonymous visitor reaches seeded real console; four roles; release version visible | Existing (local); console UX in progress | `packages/demo/test/smoke.test.ts`, console demo mode |
| Same Agent Card, policy editor and calculations; no alternate dashboard source | Existing | Same router/handlers; parity e2e test planned |
| Production defaults disable anonymous endpoints and simulation | Existing | `ROUTES` contains no `/demo/`; test in `scenarios.test.ts` |
| 16 agents, historical + dynamic activity, totals reconcile to ledger | Existing (local) | `content.test.ts`, reconciliation test |
| Pause/step/speed/reset; expiry enforced | Existing (API); console controls in progress | `scenarios.test.ts` |
| Two-context isolation incl. exports, audit, cursors, role spoofing, expired sessions | Existing (local) | `scenarios.test.ts` |
| CEO cannot mutate policy; CFO cannot suspend; role switch audited; no production role switch | Existing | `scenarios.test.ts` |
| §8 scenarios: suspend, email approval, ERP write deny, model ban + fallback, budget, candidate release | Existing (local) | `scenarios.test.ts` |
| Parallel ticks/retries no duplicates; reset drops old data; simulated IAM never "verified" | Existing (local) | `scenarios.test.ts` |
| No real inference/email/IAM in demo; execution-role denies | Code: existing; deployed role negative tests: **NOT_RUN** | provider test; CDK assertions (in progress) |
| Load test at configured concurrency; quotas; kill switch; cleanup | Quotas/kill switch existing (local); AWS load test **NOT_RUN** | `scenarios.test.ts` |
| Public repo builds/runs its own demo; official demo from pinned release | Local demo: in progress; official deployment **NOT_RUN** | — |

## Consequences
- A workspace clone writes roughly the baseline item count (measured in the operations cost report); DynamoDB `putMany`
  (BatchWriteItem) keeps creation within API limits.
- Each tick performs real service calls; the per-tick event cap bounds work. Measured store operations per tick are
  recorded with the demo cost estimate.
- The demo demonstrates product behaviour under synthetic workloads; it is not evidence of real AWS non-bypass enforcement.
