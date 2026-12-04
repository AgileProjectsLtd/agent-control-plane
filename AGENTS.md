# Notes for coding agents working in this repository

## Non-negotiable
- **ACP records and reports; it never runs an AI tool.** Never add an agent runner, agent job queue, workflow
  interpreter, arbitrary code execution, agent hosting or a function that can invoke a model.
- **Never overstate coverage.** Every entry is `declared` until a real connection to its provider exists. Do not word
  a recorded decision (suspending, a budget) as if it were applied to the tool, and never raise a coverage label on
  fixtures, demo data or anything a person typed.
- Never present fixtures or fictional demo data as an organisation's own data or as evidence from AWS.
- Do not create paid AWS resources, publish packages, push to GitHub or change DNS without explicit operator approval.
- Never persist or log prompts, model output, credentials or secrets.

## Layout
- `packages/contracts` — closed vocabularies, JSON Schemas (`src/schemas.ts` is the source), route table, deployment
  naming. Run `pnpm generate` after edits; tests fail on drift.
- `packages/config` — safe Markdown/YAML parser, schema + semantic + snapshot validation. `packages/metrics` — formulas.
- `packages/core` — domain services over the `TableStore` port, HTTP router and handlers (`src/api/handlers.ts`).
- `packages/aws-adapters` — AWS implementations of the ports. `services/*` — Lambda entry points.
- `packages/demo`, `config/demo`, `services/demo-api` — the opt-in interactive demo (fictional company, fixed date).
- `packages/ui`, `apps/console` — the console. `infra/cdk` — the stacks. `scripts/ac.ts` — operator CLI (`validate`,
  `export`, `import`, `release`, `verify-release`).
- `scripts/diagrams` — the docs diagrams (`pnpm diagrams` after a change). `scripts/security` — secret/privacy scan,
  licence policy. `docs/` — product documentation (`docs/overview.md` first).

## Repository boundary
- This repository is the complete, self-sufficient product. Never add dependencies on private code, private registries
  or project-operated services. Public CI never gets cloud credentials or publishes anything.
- Contributions require DCO sign-off by a human contributor; agents must not add `Signed-off-by` on anyone's behalf.
- `scripts/local` — local harness/demo server (simulated identities; never deployed).

## Workflow
`pnpm lint && pnpm typecheck && pnpm test` before committing. Record decisions in `docs/decisions.md`. Keep the status
statements in `README.md` and `docs/overview.md` honest: say plainly what is not built and what has not been verified
on AWS.
Contributor rules, including DCO, are in `.github/CONTRIBUTING.md`.
