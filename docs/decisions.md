# Design decisions

The decisions that shape ACP, with the reasoning a maintainer needs. Add a section here when you make a decision that
future changes must respect.

## Register first: nothing in the path of an AI tool
The first version was a self-hosted control plane that sat in the path of each agent: an agent asked for a permit
before every model call, tool calls went through a gateway, a policy engine answered allow, deny or needs approval,
releases were verified, and a scoped IAM role per agent was compiled and checked for drift. It governed agents that an
organisation built itself, on AWS, calling Amazon Bedrock under their own IAM roles.

Most organisations do not use AI that way. They use AI from several providers, most of it bought rather than built,
and what they lack first is one place that says what is in use, who owns it, what it costs and what it is worth.
The enforcement machinery covered none of that estate, and it was most of the code. It was removed, and the register
was kept and reshaped for the people who need it: organisations of one to three thousand staff (hospitals, schools,
aged care, growers) with no AI team, who sign up, name their organisation and start listing what they use.

**Consequence.** ACP prevents nothing at a provider. That is stated wherever it matters (see the sections on coverage
and lifecycle) rather than implied away. Enforcement returns only through connections to providers, one at a time,
and only when a customer needs one.

## ACP records and reports; it never runs an AI tool
No agent runner, agent hosting, job queue for agent work, workflow interpreter or arbitrary code execution, and no
function with permission to invoke a model. The only schedule is housekeeping (removing the data of deleted
workspaces). CDK assertions check that the stacks contain no ECS, Batch, Step Functions, CodeBuild, SQS or SNS
resources and that no function's role allows Bedrock, IAM writes or invoking other functions.

## The unit is a use case, not an agent
Most of an organisation's AI is not an agent: it is a licence, a feature inside an application, a public tool staff
use, or something built for them. The register holds one **use-case card** per AI activity, with a kind (`assistant`,
`embedded_feature`, `agent`, `custom_solution`, `public_tool`), the provider and product, the business unit, a named
owner, who uses it, what it is for, the kinds of information it handles, a risk rating and its limits. The code, the
API (`/api/v1/use-cases`) and the permissions say "use case" throughout. The product keeps its name.

The card describes; it does not configure anything. There is no model catalogue, no stage (sandbox or production) and
no technical registry: where a technical record exists elsewhere (a provider's admin console, an agent registry), the
card links to it with `recordUrl` rather than copying it.

**Owners are identified by email address.** An owner need not have an account. When someone signs in with that
verified address and holds the owner role, the owner-only permissions (change the card, record figures, enter
benefits, pause) apply to their use cases. This lets a register be filled in before everyone has signed up.

## One lifecycle, and a use case can start in the middle
`idea → assessed → approved → live ⇄ paused → retired`. An idea is assessed (someone has looked at what it is for and
what it handles), approved, and goes live. Organisations arrive with AI already in use, so a use case can be registered
as **already in use**: it starts `live` with no approval, which the register shows plainly (flag "in use without an
approval", metric "live without approval") instead of pretending the paperwork happened. Approval can be requested
for it afterwards.

Every step is a record of what a named person decided. Pausing needs a reason and returns a notice in words that the
tool has not been switched off and must be switched off with its provider or owner; the console must show that notice
rather than a bare success. When an entry becomes `enforced`, pausing will act at the provider and the notice will
change with it. `review` confirms an entry is still accurate; with the review rule on, an entry nobody has confirmed
or changed for six months is shown as due.

## Coverage is declared, connected or enforced, and never overstated
Every entry carries one coverage label. `declared`: recorded here by its owner, nothing checked. `connected`: activity
is read from the provider. `enforced`: a decision made here is applied at the provider. `coverageOf()` returns
`declared` for every entry, because no connection exists; the other two labels are in the vocabulary so that the
console, the API and the dashboards already say what is missing. A label may only rise on evidence from a real
connection: fixtures, demo data and anything a person types never count.

## Rules are switches, not a language
A workspace switches fixed rules on or off (`RULE_DEFINITIONS` in `packages/contracts`). Each rule is a plain
TypeScript check with a one-sentence description; there is no expression language, no policy documents and no rule
editor, because the people setting them are not engineers and a small fixed list they can read beats a flexible one
they cannot. A rule is one of two kinds, and the console says which:

- **Applied by this register**: it stops a step here (no assessment without an owner; no go-live without approval; no
  signing your own request; no validating your own benefit) or it sends an approval to a role (Compliance for high
  risk or information about people; the Chief executive for critical risk; Finance for everything, off by default).
- **Declared policy**: something people follow outside the register (no information about people in public AI
  tools). Entries that break it are flagged. Nothing is stopped, and the description says so.

A blocked step answers `rule_blocked` (or `self_approval_forbidden`) with the rule's id, so the console can name the
rule and link to it. Adding a rule is a contract change: definition, check, tests and documentation together.

## Approvals are decisions about a use case
An approval request is about one use case: either "may this be used?" or "may this one be excused from a rule?"
(only for rules that allow exceptions). The rules in force when it is requested decide which roles must sign: the IT
lead always; others as above. Every listed role signs; one rejection, with a reason, rejects the request. A person
signs every open line for a role they hold. The card cannot be changed while a request is open, so everyone signs the
same card. The request records the card's hash and what was approved (its risk, and whether it handles information
about people). An approval covers that and nothing riskier: a card later changed to a higher risk, or to handle
information about people when it did not, has a **lapsed** approval. If it was approved and not yet live it goes back
to assessed; if it is in use it stays in use and is flagged until it is approved again. Any other change (a reworded
purpose, a lower risk) leaves the approval standing and is shown as "details changed since". Making every edit void
the approval was rejected: fixing a typo would send a hospital's AI tool back for three signatures. A person who
holds every role and works alone cannot approve their own
request while the independence rule is on: the message tells them to invite a colleague or switch the rule off, and
switching it off is recorded in the audit trail. There are no notifications yet: people see what is waiting for them
when they open the console.

## Usage and cost are one record per use case per month
`{ useCaseId, month, uses, activeUsers, costMicros, source, note }`, entered by a person or imported from a bill or an
admin report. Monthly, because that is how licences are billed and how these organisations report; daily figures were
detail nobody could supply. A month is corrected by entering it again: the record's version rises and the audit event
keeps the previous figures. Every record names its source (`manual`, `import`, `synthetic-demo`), and every dashboard
says that figures are as recorded and not reconciled to a bill, and how many live use cases have no figures in the
period. Reading these from a provider is what `connected` will mean.

Dashboards are computed on request from the register, these records and the benefit ledger. There is no aggregation
job, no rollup table and no freshness watermark: at a thousand use cases and two years of months the arithmetic is
small, and a stale dashboard was a failure mode with no benefit. Reporting periods are whole UTC calendar months. A
benefit counts once, in the month its period starts.

## Money is in the workspace's currency
A workspace keeps its money in one currency (`USD, AUD, NZD, GBP, EUR, CAD`). Amounts are integers in millionths of
that currency (`...Micros`); the API never converts. The currency cannot be changed once costs or benefits are
recorded, because the stored numbers would be silently relabelled.

## Budgets are thresholds on recorded cost
A monthly limit for the organisation and for each use case (its own, or the default), compared with the cost recorded
for the current UTC month. A limit of 0 means no limit has been set, which is how a new workspace starts. Nothing is
reserved, refused or stopped, and there are no spend counters: utilisation is a sum over that month's records.

## Workspaces are the tenant boundary
One deployment serves many organisations. Each has a **workspace**; everything it owns is stored under the prefix
`WS#<id>#<generation>#` by `ScopedTableStore` and `ScopedBlobStore` (`packages/core/src/scope.ts`), which also reject
cursors from another scope. A route is either an **account** route (sign-in only: who am I, create a workspace, accept
an invitation) or a **workspace** route. For a workspace route the router asks one object, the `Tenancy`, which
workspace the request is for (header `x-acp-workspace`) and whether the caller is an active member, reading membership
strongly consistently on every request; the handler then receives a context whose storage is already narrowed. No
handler chooses a tenant, takes a workspace id as a parameter or sees shared storage. A workspace the caller does not
belong to, a suspended one and a deleted one all answer the same "not found".

Membership and roles live in the product's own table, not in sign-in groups, so they are per workspace and change
without touching the sign-in service. A person can export everything their workspace holds and can delete it by typing
its name: access ends at once, and a scheduled job removes every item and object under the prefix (found through
index `ws`), leaving a tombstone without the name. Limits (`LIMITS`) cap use cases, members, invitations and
workspaces per person, because sign-up is open.

## Sign-up is self-service; invitations send no email
People create their own account (Amazon Cognito: email and password, email verified, authenticator app optional by
default with a deployment switch to require it). The first person names the organisation and gets every role, and is
expected to hand roles to colleagues. Microsoft sign-in is a later, optional addition for organisations that have it.

An invitation is a record: an email address and the roles it will get, valid for thirty days. **No email is sent.**
The service has no outbound email of its own, and an open sign-up service that emails addresses typed by strangers is
an abuse channel. The inviter shares the sign-up link; the invitee sees the invitation after signing in with that
address, and can accept only if the sign-in service has verified it.

## Roles are fixed; a workspace assigns them
Six roles defined in code (`ROLE_DEFINITIONS`): Chief executive, Finance lead, IT lead, Compliance lead, Use-case
owner, Administrator. A workspace assigns roles to people; it cannot redefine them. Everyone in a workspace can read
the whole register: at this size, hiding one department's AI from another works against the point of a register.
There is no business-unit scoping of permissions. Separation of duties comes from the rules, not from role design.

## One API, for signed-in people
Every route is under `/api/v1`, authorised by a Cognito access token, re-checked in the application, and served by one
Lambda. There is no machine caller and no second API for reporting. The route table in `packages/contracts` is the
single source for the router, the API Gateway routes and the OpenAPI document.

## TypeScript monorepo with a pinned toolchain
pnpm workspaces with exact versions and a committed lockfile. TypeScript 6.0.x (typescript-eslint and other tools do
not yet support 7.x). Workspace packages are consumed as TypeScript source; Vitest, tsx and esbuild compile on the fly
and Lambdas are bundled by esbuild. JSON Schema (2020-12) with Ajv; types are generated by `pnpm generate` and a test
fails if they are stale. Workspace packages use the private `@acp/*` namespace and are not published.

## Serverless, with separate DynamoDB tables
Four on-demand tables (`registry`, `config`, `ledger`, `audit`) so that retention and IAM boundaries differ where they
should: point-in-time recovery on all of them; the audit table is append-only for the API. Generic `pk`/`sk` keys,
a sparse listing index, and index `ws` (deployed as `workspace`: DynamoDB index names need three characters) used only to delete a workspace; no index is used to decide access. A
single-table design was rejected because it hides IAM and retention boundaries; RDS and ECS were rejected for idle
cost and administration.

## Storage port with optimistic concurrency
Domain services use a narrow `TableStore` port (get, put, delete, query, transact) with a closed condition language.
Every mutable record carries a `revision`; updates are conditional on it, with bounded retries, and multi-item
invariants use transactions (an approval's last signature and the use case becoming approved commit together). An
in-memory implementation with identical semantics backs tests and the local server; the DynamoDB implementation lives
in `@acp/aws-adapters`.

## Cards and settings are stored as versioned Markdown, and edited through forms
A use-case card and each settings document (organisation, rules, budgets) is a Markdown file with YAML front matter,
validated against a JSON Schema and stored as immutable revisions (content in S3 by hash, metadata in the `config`
table); one manifest pointer names the current settings and is swapped conditionally. This is storage and an export
format, not a feature people see: forms send JSON, the server serialises it (`toMarkdown`), and a workspace export
returns the files. The generic upload, validate and activate routes are gone, and a settings change takes effect in
the same step as saving it. The parser accepts YAML 1.2 core only: unique string keys, no anchors, aliases or custom
tags, 256 KiB limit, unknown fields rejected. The four executive views and the roles are constants in code, not
documents.

## The risk questions suggest; only the chosen level is kept
The form asks five yes-or-no questions and suggests a risk level from them. The person chooses the level, and the card
keeps the level and nothing else: the answers are not stored and the card schema did not change. Stored answers would
be a second record of risk that could disagree with the first, would have to be kept current on every edit, and would
read as an assessment the organisation had made when it is a prompt to think. The level is already what the rules and
approvals act on, and it is the organisation's judgement: a suggestion never overrides it and a lower choice is not
blocked. The rule is fixed in code (`apps/console/src/triage.ts`) and described in [reference](reference.md); it is
checked against the wording of each level, and adding a "yes" never lowers the suggestion.

## A spreadsheet import is checked whole before anything is written
`POST /use-cases/import` takes up to 200 rows and validates all of them before writing any, the same way a single
registration is validated. A name or id already in the register (retired entries aside) or earlier in the request is an
error, not a warning: choosing the same file twice is the commonest mistake, and this way it adds nothing. Rows are
then written a few at a time, each with its own audit event. The writes are not one transaction: if one fails, no
further row is started and the reply says what became of every row; sending the file again marks the rows that went
in. Only someone who can add any use case can import; an owner adds their own one at a time. The console reads CSV and
pasted rows itself and takes no spreadsheet library: workbook files are refused with instructions to save as CSV.

## Fictional data is always labelled
`synthetic-demo` is an activity source. Every figure written by the demo carries it, demo installations show a
persistent marker and dashboards say when they include it. `ScenarioProfile` documents are demo content files and are
rejected inside a workspace. Fictional figures are never presented as an organisation's own.

## The demo is a temporary workspace built by the real services
`packages/demo` is a separate entry point deployed only by the demo stack; its routes are kept out of the product
route table, so the hosted service never exposes anonymous or persona-switching endpoints. A visitor gets their own
workspace (the same scoping as a real one, with an expiry), built by calling the same services a person would: a
fictional organisation's register, approvals, monthly figures from seeded scenario profiles, budgets and benefits.
The visitor picks a persona and uses the unchanged product API. See [demo](demo.md).

## Release candidates are built here and published nowhere
`pnpm ac release` builds a candidate (bundles, templates, SBOM, a manifest of hashes) from a clean tree and
`verify-release` checks one against its manifest. Public CI builds candidates and never holds cloud credentials. This
stayed through the strip because the hosted demo is deployed from a verified candidate, not from a branch.

Every merge to `main` builds one, numbered `<package version>-rc.<run number>`, and attests which commit and workflow
produced it. A deployment can then take "the candidate built from this commit" without anyone copying a version, a
commit and a digest between two repositories: the attestation carries what those hand-copied values used to assert.
A candidate can still be built by hand with a chosen version.

## Code comes from the maintainers only, and there is no sign-off
The code is public under Apache-2.0 so that the organisations it is for, and anyone advising them, can read what it
does. It is a free tool run by one company, not a community project: pull requests are limited to collaborators,
problems and ideas come in as issues, and vulnerabilities through private reporting. The Developer Certificate of
Origin sign-off was dropped with that: it exists to record that an outside contributor may submit their change, and
there are no outside contributors. If outside contributions are ever accepted, bring a sign-off or a contributor
agreement back first.

## Dashboard charts are drawn at their measured size
Charts are drawn in the pixel size of their container rather than scaled from a fixed drawing, so chart text is one
size at every width (12px, stepping down once to 11px for category labels) and the plot fills its card. A chart changes
form instead of clipping or shrinking: a few categories whose labels fit are columns with the value on each cap; long
lists, long labels and narrow screens become ranked horizontal bars; one value is a figure; a time series with a single
period is a set of figures, not isolated dots. A period still in progress is a dashed tail labelled "so far". Series
colours are four fixed tokens per theme (cobalt, amber, teal, violet), checked for colour-vision deficiency and contrast
against the card surface; a fifth series takes a neutral. Every chart has a hover and arrow-key readout and the same
data as a table.

