# Notes for coding agents working in this repository

## Non-negotiable
- **ACP controls agents; it never runs agents.** Never add an agent runner, agent job queue, workflow interpreter,
  arbitrary code execution or agent hosting to ACP. Example agents deploy as separate stacks (`examples/`).
- Never represent fixtures, synthetic provider output or simulated adapters as live data or AWS evidence.
- Do not create paid AWS resources, publish packages, push to GitHub or change DNS without explicit operator approval.
- Never persist or log prompts, model output, credentials or secrets by default.

## Layout
- `packages/contracts` — closed vocabularies, JSON Schemas (`src/schemas.ts` is the source), route table, deployment
  naming. Run `pnpm generate` after edits; tests fail on drift.
- `packages/config` — safe Markdown/YAML parser, schema + semantic + snapshot validation.
- `packages/policy` — pure evaluator. `packages/metrics` — formulas. `packages/iam-policy-compiler` — IAM documents + drift.
- `packages/core` — domain services over the `TableStore` port, HTTP router and handlers (`src/api/handlers.ts`).
- `packages/aws-adapters` — AWS implementations of the ports. `services/*` — Lambda entry points.
- `apps/console` — customer SPA. `infra/cdk` — customer stacks. `scripts/ac.ts` — operator CLI (incl. `release`, `verify-release`).
- `scripts/security` — secret/privacy scan, licence policy, third-party notices. `SPECIFICATION.md` — product contract.

## Repository boundary
- This repository is the complete, self-sufficient product. Never add dependencies on private code, private registries,
  project-operated services or the maintainers' operations repository; never reference it. The marketing website and
  official release publication are not here. Public CI never gets cloud credentials or publishes anything.
- Contributions require DCO sign-off by a human contributor; agents must not add `Signed-off-by` on anyone's behalf.
- `scripts/local` — local harness/demo server (simulated identities; never deployed).

## Workflow
`pnpm lint && pnpm typecheck && pnpm test` before committing. Add ADRs for decisions (`docs/adr`). Keep
`IMPLEMENTATION_STATUS.md` accurate: mark anything not executed against AWS as `NOT_RUN`.
