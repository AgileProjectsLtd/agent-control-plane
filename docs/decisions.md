# Design decisions

Decisions that future changes must respect, each with its reason. Add a section when you make one.

## Register first: nothing in the path of an AI tool
ACP is a register for organisations whose AI is mostly bought, not built. It does not sit between a person and a
tool, and it prevents nothing at a provider. An earlier design that sat in the path of each model call was removed.
Control at a provider returns only through connections, one at a time, when a customer needs one.

## ACP records and reports; it never runs an AI tool
No agent runner or hosting, no job queue or workflow engine, no arbitrary code execution, and no function with
permission to call a model. The only schedule is the daily clean-up of deleted workspaces. Tests on the stacks check
this.

## The unit is a use case, not an agent
Most of an organisation's AI is a licence, a feature inside an application or a public tool. The register holds one
card per use case. The card describes; it configures nothing. Where a technical record exists elsewhere, the card
links to it.

**Owners are identified by email address.** An owner need not have an account, so a register can be filled in before
everyone has signed up.

## One lifecycle, and a use case can start in the middle
`idea → assessed → approved → live ⇄ paused → retired`. Organisations arrive with AI already in use, so a use case can
be registered as live with no approval. The register shows that plainly ("live without approval").

Every step records what a named person decided. Pausing returns a notice that the tool has not been switched off;
the console must show it, not a bare success.

## Coverage is declared, connected or enforced, and never overstated
Every entry carries one label. `coverageOf()` returns `declared` for all of them, because no connection exists; the
other two labels exist so the console already says what is missing. A label may rise only on evidence from a real
connection: demo data and anything a person types never count.

## Rules are switches, not a language
A workspace switches a fixed list of rules on or off (`RULE_DEFINITIONS`). There is no expression language and no
rule editor, because the people setting them are not engineers. A rule is either applied inside the register or is
*declared policy* (entries that break it are flagged and nothing is stopped), and the console says which.

## Approvals are decisions about one use case
The rules in force when approval is asked for decide which roles must sign. The card cannot be changed while a
request is open, so everyone signs the same card.

An approval covers the risk and the kinds of information it was given for. A later change to a higher risk, or to
handle information about people, makes it lapse. Any other edit leaves it standing: otherwise fixing a typo would
send a hospital's tool back for three signatures.

## Usage and cost are one record per use case per month
Monthly, because that is how licences are billed. A month is corrected by entering it again. Every view says that
figures are as recorded and how many live use cases have none.

Views are computed on request, with no aggregation job and no stored totals: a stale view is a failure with no
benefit.

## Money is in the workspace's currency
One currency per workspace, stored as whole millionths. Nothing is converted. The currency cannot be changed once
costs or benefits are recorded, because the stored numbers would silently change meaning.

## Budgets are thresholds on recorded cost
A monthly limit is compared with the cost recorded for the month. Nothing is reserved, refused or stopped. A limit of
0 means none is set.

## Workspaces are the tenant boundary
Everything a workspace owns is stored under its own prefix (`packages/core/src/scope.ts`). The router decides, on
every request, which workspace it is for and whether the caller is an active member, then hands the handler storage
already narrowed to that workspace. No handler chooses a workspace, takes a workspace id as a parameter, or sees
shared storage.

Membership and roles live in the product's own table, not in the sign-in service. Limits (`LIMITS`) cap what one
workspace or person can create, because sign-up is open.

## Sign-up is self-service; invitations send no email
People create their own account. The first person in a workspace gets every role and hands roles on. An invitation is
a record, not a message: a service with open sign-up that emails addresses typed by strangers is a channel for
abuse. Microsoft sign-in is a later option.

## Roles are fixed; a workspace assigns them
Six roles defined in code (`ROLE_DEFINITIONS`). Everyone in a workspace can read the whole register: hiding one
department's AI from another defeats the point. Separation of duties comes from the rules, not from the roles.

## One API, for signed-in people
Every route is under `/api/v1`, needs a Cognito access token, and is served by one Lambda. The route table in
`packages/contracts` generates the router, the API Gateway routes and the OpenAPI document.

## Serverless, with separate tables
Four on-demand DynamoDB tables (`registry`, `config`, `ledger`, `audit`) so that permissions and retention can differ:
the API can add to the audit table but cannot change or delete what is there. No index is used to decide access.

## A storage port, with every update conditional
Services use a narrow `TableStore` port. An update succeeds only against the revision it read. An in-memory
implementation with the same behaviour backs the tests and the local server.

## Cards and settings are stored as versioned Markdown, and edited through forms
Each card and settings document is a Markdown file, checked against a schema and stored as versions that are never
overwritten. This is storage and an export format: people use forms.

## The risk questions suggest; only the chosen level is kept
Five questions suggest a level; the person chooses. The answers are not stored: they would be a second record of risk
that could disagree with the first. A suggestion never overrides the choice.

## A spreadsheet import is checked whole before anything is written
All rows are checked first. A name already in the register is an error, so choosing the same file twice adds
nothing. The console reads CSV and pasted rows itself and takes no spreadsheet library.

## Made-up data is always labelled
Every figure the demo writes carries the source `synthetic-demo`, the demo shows a persistent marker, and views say
when they include such figures. That source and the demo's content files are refused in a real workspace.

## The demo is a temporary workspace built by the real services
`packages/demo` is a separate entry point, deployed only by the demo stack, and its routes are not in the product's
route table. A visitor's copy is built by the same services a person would use (see [demo](demo.md)).

## Release candidates are built here and published nowhere
Every merge to `main` builds a candidate (`<version>-rc.<run number>`) and attests which commit and workflow produced
it. Deployments take a candidate, never a branch. Public CI holds no cloud credentials.

## Code comes from the maintainers only, and there is no sign-off
The code is public so that anyone can read what it does. It is a free tool run by one company, not a community
project: pull requests are limited to collaborators and ideas come in as issues. If outside contributions are ever
accepted, bring a sign-off or a contributor agreement back first.

## Toolchain
pnpm workspaces with exact versions and a committed lockfile. TypeScript 6.0.x, until the lint tools support 7.
Types and schemas are generated by `pnpm generate`, and a test fails if they are stale.

## Charts are drawn at their measured size
A chart is drawn in the pixel size of its container, and changes form instead of clipping or shrinking its text.
Every chart has a keyboard readout and the same data as a table.
