# Design decisions

The decisions that shape ACP, with the reasoning a contributor needs. Add a section here when you make a decision that
future changes must respect.

## Register first: nothing in the path of an AI tool
The first version was a self-hosted control plane that sat in the path of each agent: an agent asked for a permit
before every model call, tool calls went through a gateway, a policy engine answered allow, deny or needs approval,
releases were verified, and a scoped IAM role per agent was compiled and checked for drift. It governed agents that an
organisation built itself, on AWS, calling Amazon Bedrock under their own IAM roles.

Most organisations do not use AI that way. They use AI from several providers, most of it bought rather than built,
and what they lack first is one place that says what is in use, who owns it, what it costs and what it is worth.
The enforcement machinery covered none of that estate, and it was most of the code.

So this version removes the enforcement path and keeps the register: Agent Cards, owners, lifecycle, budgets,
benefits, the four role views, roles and audit. Removed: model permits and usage reconciliation, the tool gateway,
the policy engine and policy documents, approvals, releases and evaluations, the IAM compiler and controller, workload
identity and the agent and deploy APIs, the SDK, the installer and its backup, upgrade and doctor commands, and the
fleet test. Approvals and rules were on the list to keep, but they existed only to answer permit and tool requests;
they are expected to return as approval of a use case before it goes live and as plain rule settings.

**Consequence.** ACP now prevents nothing. That is stated wherever it matters (see the next three sections) rather
than implied away. Enforcement returns only through connections to providers, one provider at a time.

## ACP records and reports; it never runs an AI tool
No agent runner, agent hosting, job queue for agent work, workflow interpreter or arbitrary code execution, and no
function with permission to invoke a model. The only schedule is ACP's own aggregation. CDK assertions check that the
stacks contain no ECS, Batch, Step Functions, CodeBuild, SQS or SNS resources and that no function's role allows
Bedrock, IAM writes or invoking other functions.

## Coverage is declared, connected or enforced, and never overstated
Every entry carries one coverage label. `declared`: recorded here by its owner, nothing checked. `connected`: activity
is read from the provider. `enforced`: a decision made here is applied at the provider. `coverageOf()` returns
`declared` for every entry, because no connection exists; the other two labels are in the vocabulary so that the
console, the API and the dashboards already say what is missing. A label may only rise on evidence from a real
connection: fixtures, demo data and anything a person types never count.

## Lifecycle changes are recorded decisions
An entry is `draft`, `active`, `suspended` or `retired`. Activating needs a business owner; suspending needs a reason;
resuming returns the entry to its earlier state. These are records of what a named person decided. Suspending returns
the entry together with a notice in words that the tool has not been switched off and must be switched off with its
provider or owner, and the console must show that notice rather than a bare success. When an entry becomes
`enforced`, suspension will act at the provider and the notice will change with it.

## Dashboards are computed from daily activity summaries only
One record per entry, stage and day holds runs, outcomes, model calls, tokens and cost, with its source. Summaries are
idempotent per entry, stage and day. They are the only source of activity and cost figures: there are no runs, events
or usage reports from agents any more. In this version only the demo baseline and the test harness write them; a way
for people to enter or import them is the next step, and reading them from a provider is what `connected` will mean.
Counts of entries come from the register itself.

## Budgets are thresholds on recorded spend
Money is integer micro-USD. A budget is a monthly limit per entry and for the organisation; importing a summary adds
its cost to that month's counters, and utilisation is spend over limit for the current UTC month. Nothing is reserved,
refused or stopped. The first version's worst-case reservations existed because ACP issued permits; without permits
they have nothing to bound.

## One API, for signed-in people
Every route is under `/api/v1`, authorised by a Cognito access token, and checked on the server against the caller's
permissions, business units and ownership; out-of-scope objects are reported as not found. The IAM-authenticated agent
and deploy APIs are gone, so there is no machine caller. Roles are a closed set of six (`ceo`, `cfo`, `cto`,
`compliance`, `agent_owner`, `administrator`) mapped from sign-in groups.

## TypeScript monorepo with a pinned toolchain
pnpm workspaces with exact versions and a committed lockfile. TypeScript 6.0.x (typescript-eslint and other tools do
not yet support 7.x). Workspace packages are consumed as TypeScript source; Vitest, tsx and esbuild compile on the fly
and Lambdas are bundled by esbuild. JSON Schema (2020-12) with Ajv; types are generated by `pnpm generate` and a test
fails if they are stale. Workspace packages use the private `@acp/*` namespace and are not published yet; rename the SDK
before publishing it.


## Serverless, with separate DynamoDB tables
Six on-demand tables (`registry`, `config`, `runs`, `ledger`, `audit`, `aggregates`) so that retention and IAM
boundaries differ where they should: point-in-time recovery for everything except `aggregates`, which is recomputed;
the audit table is append-only for writers. Generic `pk`/`sk` keys with optional sparse indexes that are never used to
decide access. `runs` now holds only daily activity summaries and keeps its name from the first version. A
single-table design was rejected because it hides IAM and retention boundaries; RDS and ECS were rejected for idle
cost and administration.

## Storage port with optimistic concurrency
Domain services use a narrow `TableStore` port (get, put, delete, query, transact) with a closed condition language.
Every mutable record carries a `revision`; updates are conditional on it, with bounded retries, and multi-item
invariants use transactions. An in-memory implementation with identical
semantics backs tests and the local server; the DynamoDB implementation lives in `@acp/aws-adapters`.


## Markdown configuration with immutable revisions
Every document has a stable id; uploads create immutable revisions (content in S3 by hash, metadata in the `config`
table). Activation validates the whole candidate snapshot, including every registered Agent Card, then swaps a single
manifest pointer conditioned on its expected revision (409 on conflict) and audits old and new hashes; rollback is a
new activation of an older revision. The API reads the pointer strongly consistently on every request and answers 503
on a missing or mismatched hash. Agent Cards use the same revision store. The parser accepts YAML 1.2 core only: unique
string keys, no anchors, aliases or custom tags, 256 KiB limit, unknown fields rejected. The console writes Agent
Cards from a form; the server stays the only validator, and a test holds the console's writer to the server's parser.
The other documents have no editing screens yet and are changed through the API.

## Daily rollups recomputed from the records
Aggregation recomputes rollups from the stored summaries and benefits every few minutes and overwrites them, which is
idempotent by construction. Dashboards read rollups and small snapshots only. Aggregation failing never affects the
register. Very large estates will need incremental rollups.

## Fictional data is always labelled
`synthetic-demo` is a model provider with no model behind it, and a summary source. Every summary written by the demo
or the local server carries that source, demo installations show a persistent marker, and `ScenarioProfile` documents
are rejected outside them. Fictional figures are never presented as an organisation's own.

## Interactive demo is opt-in, workspace-scoped and a fixed picture
`packages/demo` is a separate entry point deployed only by the demo stack; its routes are kept out of the product route
table, so installations never expose anonymous or role-switching endpoints. The demo serves the unchanged product API
on per-visitor workspaces isolated in the storage layer (every key prefixed, foreign cursors rejected, TTL capped),
with HttpOnly session cookies, CSRF tokens, exact allowed origins, quotas and a kill switch.

The first version's demo drove simulated agents through permits, tools and approvals on a clock the visitor could
speed up. With those gone, the demo is a baseline built once: the fictional company's register and 30 days of
summaries generated from seeded scenario profiles, as of one fixed date. Visitors change the register and see the
result; no new activity arrives. A live simulation belongs with the rewrite of the public demo. See [demo](demo.md).

## Release candidates are built here and published nowhere
`pnpm ac release` builds a candidate (bundles, templates, SBOM, a manifest of hashes) from a clean tree and
`verify-release` checks one against its manifest. Public CI builds candidates and never holds cloud credentials. This
stayed through the strip because the hosted demo is deployed from a verified candidate, not from a branch.

## Dashboard charts are drawn at their measured size
Charts are drawn in the pixel size of their container rather than scaled from a fixed drawing, so chart text is one
size at every width (12px, stepping down once to 11px for category labels) and the plot fills its card. A chart changes
form instead of clipping or shrinking: a few categories whose labels fit are columns with the value on each cap; long
lists, long labels and narrow screens become ranked horizontal bars; one value is a figure; a time series with a single
period is a set of figures, not isolated dots. A period still in progress is a dashed tail labelled "so far". Series
colours are four fixed tokens per theme (cobalt, amber, teal, violet), checked for colour-vision deficiency and contrast
against the card surface; a fifth series takes a neutral. Every chart has a hover and arrow-key readout and the same
data as a table.

