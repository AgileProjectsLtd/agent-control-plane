# Notes for coding agents working in this repository

## Non-negotiable
- **ACP records and reports; it never runs an AI tool.** Never add an agent runner, agent job queue, workflow
  interpreter, arbitrary code execution, agent hosting or a function that can invoke a model.
- **Never overstate coverage.** Every entry is `declared` until a real connection to its provider exists. Do not word
  a recorded decision (pausing, a rule, a budget) as if it were applied to the tool, and never raise a coverage label on
  fixtures, demo data or anything a person typed.
- Never present fixtures or fictional demo data as an organisation's own data or as evidence from AWS.
- Do not create paid AWS resources, publish packages, push to GitHub or change DNS without explicit operator approval.
- Never persist or log prompts, model output, credentials or secrets.

## Layout
- `packages/contracts` — closed vocabularies (states, kinds, rules, roles, permissions), the four views, JSON Schemas
  (`src/schemas.ts` is the source), API types, route table, deployment naming. Run `pnpm generate` after edits; tests
  fail on drift.
- `packages/config` — safe Markdown/YAML parser and validation. `packages/metrics` — formulas over monthly records.
- `packages/core` — domain services over the `TableStore` port (`src/services`), workspaces and tenancy
  (`src/scope.ts`, `src/tenancy.ts`, `src/services/workspaces.ts`), HTTP router and handlers (`src/api`).
- `packages/aws-adapters` — AWS implementations of the ports. `services/*` — Lambda entry points.
- `packages/demo`, `config/demo`, `services/demo-api` — the opt-in interactive demo (a fictional organisation).
- `packages/ui`, `apps/console` — the console. `infra/cdk` — the stacks. `scripts/ac.ts` — operator CLI.
- `scripts/diagrams` — the docs diagrams (`pnpm diagrams` after a change). `scripts/security` — secret/privacy scan,
  licence policy. `docs/` — product documentation (`docs/overview.md` first).

## Tenancy
- A workspace route handler works only through `rc.ctx`, whose storage is already narrowed to one workspace. Never
  give a handler the root context, never take a workspace id from a path, query or body, and never filter by
  workspace inside a service.
- Anything stored for a workspace goes through the scoped stores. New shared (root) records need a key that cannot
  collide with `WS#` and a reason to exist.
- A change to routing, scoping, membership or deletion needs an adversarial test next to the existing ones.

## Words
The people using this are not engineers. In anything a person reads (console, API messages, docs): "use case",
"owner", "approve", "pause", "rule", "workspace"; not "agent" for the unit, and not "manifest", "revision",
"tenant", "config" or "RBAC". No new rule language, registry or configuration surface: if a provider or an existing
tool already holds something, link to it.

## Repository boundary
- This repository is the complete, self-sufficient product. Never add dependencies on private code, private registries
  or project-operated services. Public CI never gets cloud credentials or publishes anything.
- Only the maintainers commit here: outside pull requests are not accepted and there is no sign-off (DCO)
  requirement. Do not add `Signed-off-by` lines.
- `scripts/local` — local harness/demo server (simulated identities; never deployed).

## Workflow
`pnpm lint && pnpm typecheck && pnpm test` before committing. Record decisions in `docs/decisions.md`. Keep the status
statements in `README.md` and `docs/overview.md` honest: say plainly what is not built and what has not been verified
on AWS.
Maintainer rules are in `.github/CONTRIBUTING.md`. Every merge to `main` builds an attested release candidate.
