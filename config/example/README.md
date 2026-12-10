# Example organisation (made up)

Everything in this directory is made up, for local development, the tests and the public demo: the organisation, the
people, the use cases, the figures and the benefits. None of it describes a real organisation or a real system, and
every figure built from it is stored with the source `synthetic-demo`.

The demo organisation is **Wattlebrook Veterinary Group**, a made-up group of animal hospitals and clinics that keeps
its accounts in Australian dollars.

| Path | What it holds |
|---|---|
| `organisation.md` | The organisation's name, currency and business units |
| `rules.md` | Which rules are switched on |
| `budgets.md` | Monthly limits for the organisation and for some use cases |
| `use-cases/` | One card for each AI use case in the list |
| `aws-agents.json` | The simulated AWS account: made-up agents, and which entry each is linked to. Nothing in it exists at AWS |
| `scenarios/` | One profile for each use case that has monthly usage and cost: the ranges the made-up figures fall in |
| `people.json` | The people in the demo workspace. Six of them (`demo-ceo`, `demo-cfo`, `demo-cto`, `demo-compliance`, `demo-owner`, `demo-administrator`) are the people a visitor can act as; the others own use cases |
| `seed.json` | What has happened to each use case (registered, assessed, approved, paused and so on, and how many days ago), and the benefits that have been claimed |

`packages/example` reads these files and builds the demo workspace by calling the same services the product uses, so the
list of use cases, approvals, figures and audit trail are in the state a real workspace would be in. Monthly figures end in the
month the workspace is built.

Check the directory with:

```bash
pnpm validate-config
```
