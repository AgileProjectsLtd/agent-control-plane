# Notes for coding agents working in this repository

## Non-negotiable
- **ACP is a tool an organisation installs in its own AWS account.** There is no hosted service: do not add one, a
  public sign-up, a call home, telemetry or anything that sends an installation's data elsewhere. One installation
  holds one organisation. The demo is the only thing the maintainers host.
- **ACP records and reports; it never runs an AI tool.** Never add an agent runner, agent job queue, workflow
  interpreter, arbitrary code execution, agent hosting or a function that can invoke a model.
- **Never overstate coverage.** Every entry is `declared` until a person links it to an agent that the connection to
  AWS itself found; nothing a person types raises the label. Do not word a recorded decision (pausing, a rule, a
  budget) as if it were applied to the tool. Say an AWS agent is switched off only when AWS reported it after the
  change, and show a failed or partial switch plainly. A link to the simulated connector (demo, local server, tests)
  must be labelled "simulated" wherever it shows.
- **The connection to AWS agents switches; it never runs.** Its permissions live in one function (`agents`) that has
  no data access and takes a closed set of requests. Never give any function permission to invoke an agent, a runtime
  or a model, any `iam:*` action, or to create or delete agents. Nothing switches an agent but a person's pause,
  resume or retire. The stack tests assert the exact action list: change both together, with `docs/security.md`.
- Never present fixtures or fictional demo data as an organisation's own data or as evidence from AWS.
- Do not create paid AWS resources, publish packages, push to GitHub or change DNS without the maintainer's explicit approval.
- Never persist or log prompts, model output, credentials or secrets.

## Layout
- `packages/contracts` - closed vocabularies (states, kinds, rules, roles, permissions), the four views, JSON Schemas
  (`src/schemas.ts` is the source), API types, route table, deployment naming. Run `pnpm generate` after edits; tests
  fail on drift.
- `packages/config` - safe Markdown/YAML parser and validation. `packages/metrics` - formulas over monthly records.
- `packages/core` - domain services over the `TableStore` port (`src/services`), workspaces and tenancy
  (`src/scope.ts`, `src/tenancy.ts`, `src/services/workspaces.ts`), HTTP router and handlers (`src/api`).
- `packages/aws-adapters` - AWS implementations of the ports. `services/*` - Lambda entry points.
- `packages/example`, `config/example` - the made-up example organisation, for the local server and the tests. The
  hosted demo is built outside this repository from a release; it relies on the console's demo mode
  (`apps/console/src/demo.tsx`) and the `/demo/v1` contract (`packages/contracts/src/demo.ts`), so change those with care.
- `packages/ui`, `apps/console` - the console. `infra/cdk` - the stacks. `scripts/ac.ts` and `install.sh` - install,
  upgrade and uninstall for an organisation's AWS administrator (`scripts/install.ts`), and the maintainers' release checks.
- `scripts/diagrams` - the docs diagrams (`pnpm diagrams` after a change). `scripts/security` - secret/privacy scan,
  licence policy. `scripts/local` - local server (simulated identities; never deployed). `docs/` - product
  documentation (`docs/overview.md` first).

## Tenancy
- A workspace route handler works only through `rc.ctx`, whose storage is already narrowed to one workspace. Never
  give a handler the root context, never take a workspace id from a path, query or body, and never filter by
  workspace inside a service.
- Anything stored for a workspace goes through the scoped stores. New shared (root) records need a key that cannot
  collide with `WS#` and a reason to exist.
- A change to routing, scoping, membership or deletion needs an adversarial test next to the existing ones.
- An AWS installation holds one workspace, set up only by the administrator named at install, and nobody can make
  their own account (`packages/core/test/installation.test.ts`). The local server keeps several workspaces; the
  isolation tests rely on that.

## Words
The people using this are not engineers. The product is "Agent Control Plane" (ACP), not "the register"; what it holds
is "your list" or "the list of use cases". In anything a person reads (console, API messages, docs): "use case",
"owner", "approve", "pause", "rule", "workspace"; not "agent" for the unit, and not "manifest", "revision",
"tenant", "config" or "RBAC". No new rule language, registry or configuration surface: if a provider or an existing
tool already holds something, link to it.

## Repository boundary
- This repository is the complete, self-sufficient product. Never add dependencies on private code, private registries
  or project-operated services. Public CI never gets cloud credentials or publishes anything.
- There is no sign-off (DCO) requirement. Do not add `Signed-off-by` lines.

## Workflow
- `pnpm lint && pnpm typecheck && pnpm test` before committing. Every merge to `main` builds an attested release candidate.
- Never claim more than the product does. Test and trial-run accounts stay out of the public docs.
- A change to what installing creates, asks or keeps changes `docs/install.md` too. When a change makes or alters a
  design decision, say so in the pull request.
