# Design decisions

Decisions that future changes must respect, each with its reason. Add a section when you make one.

## Register first: nothing in the path of an AI tool
ACP is a register. Most AI in an organisation is bought, not built, so it does not sit between a person and a
tool, and it prevents nothing at a provider. An earlier design that sat in the path of each model call was removed.
Control at a provider returns only through connections, one at a time, when an organisation needs one.

## ACP records and reports; it never runs an AI tool
No agent runner or hosting, no job queue or workflow engine, no arbitrary code execution, and no function with
permission to call a model. The only schedules are the daily clean-up of deleted workspaces and the daily look at
AWS agents. Tests on the stacks check this. Switching an agent off is not running it: the function that does it
cannot invoke one.

## The unit is a use case, not an agent
Most of an organisation's AI is a licence, a feature inside an application or a public tool. The register holds one
card per use case. The card describes; it configures nothing. Where a technical record exists elsewhere, the card
links to it.

**Owners are identified by email address.** An owner need not have an account, so a register can be filled in before
everyone has been invited.

## One lifecycle, and a use case can start in the middle
`idea → assessed → approved → live ⇄ paused → retired`. Organisations arrive with AI already in use, so a use case can
be registered as live with no approval. The register shows that plainly ("live without approval").

Every step records what a named person decided. Pausing returns a notice that says what happened to the tool: not
switched off (no connection), switched off at AWS (confirmed), or not applied. The console must show it, not a bare
success.

## Coverage is declared, connected or enforced, and never overstated
Every entry carries one label. It is `declared` unless a person has linked the entry to an agent the connection
itself found; then it is `enforced` if this installation may switch that agent, and `connected` if not. Nothing a
person types raises it. The demo's link is to a simulated account and is labelled "simulated" wherever it shows.

## The first connection: AI agents in the installation's own AWS account
People asked for control that works out of the box. The one place that is possible without storing a credential is
the account ACP already runs in, so the first connection covers Amazon Bedrock agents and AgentCore runtimes there.

- **People decide; ACP applies.** A switch happens only when a person pauses, resumes or retires a linked entry.
  No rule, budget or schedule switches anything.
- **Never say off unless AWS said so.** After each change the state is read back. A failure or a partial result is
  recorded, shown on the entry with a retry, and the decision stays recorded. The daily check reports drift.
- **Switching uses the agent's own controls, not IAM.** A Bedrock alias is set to refuse requests; an AgentCore
  runtime gets one fixed-id deny statement in its resource policy, merged with whatever is there and removed alone.
  ACP writes no IAM policy, so it cannot lock anyone out of anything else.
- **One function holds the permissions.** It has no data access and takes five fixed requests. The API and the daily
  check can only invoke it. A flaw in the API therefore cannot reach AWS agents except through those five requests.
- **A person's figure wins.** A reading of usage sits beside a typed figure and replaces it only where nobody typed
  one. Cost is never read or estimated: CloudWatch has no cost, and Cost Explorer charges per request.
- **Turned down at install.** `--agent-control read-only` or `off`, and `--agent-tag` to limit switching.
- **Later.** AWS Agent Registry could become another source of agents; the connection does not depend on it. A
  second AWS account needs a role to assume. Azure needs a credential for the customer's tenant stored in the
  installation, which nothing here does yet.

## Rules are switches, not a language
A workspace switches a fixed list of rules on or off (`RULE_DEFINITIONS`). There is no expression language and no
rule editor: a short list anyone can read beats a flexible one few can. A rule is either applied inside the register or is
*declared policy* (entries that break it are flagged and nothing is stopped), and the console says which.

## Approvals are decisions about one use case
The rules in force when approval is asked for decide which roles must sign. The card cannot be changed while a
request is open, so everyone signs the same card.

An approval covers the risk and the kinds of information it was given for. A later change to a higher risk, or to
handle information about people, makes it lapse. Any other edit leaves it standing: otherwise fixing a typo would
send a tool back for three signatures.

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
workspace can hold.

An installation holds one workspace (next section). The boundary stays, with its tests, because the demo holds many
workspaces at once and because it is what keeps a signed-in non-member out.

## You run it yourself: one organisation per installation, and no hosted service
ACP is a tool an organisation installs in its own AWS account. There is no service run by the maintainers and none is
planned. This reverses an earlier decision to host one service that anyone could sign up to. The reasons: an
organisation's record of its AI, with its owners' names and its costs, belongs in an account the organisation
controls; and a free tool should not depend on someone else paying to host it.

What follows from it, and must stay true:

- **One organisation.** An AWS installation holds exactly one workspace. A record written with the workspace
  (`INSTALLATION`/`ORGANISATION` in the registry table) makes a second one fail, even if two people try at once.
- **The first administrator is named at install** (`adminEmail`, required). Only that verified address can set the
  organisation up. The functions refuse to start without it.
- **No public sign-up.** The user pool will not register anyone. The product makes an account for the administrator
  named at install and for each person an administrator invites (`AdminCreateUser`), and the sign-in service emails
  them a temporary password. A pre-sign-up check was considered and rejected: switching registration off is one
  setting with nothing to get wrong. An invitation that cannot be emailed is not recorded.
- **No service operator.** The cross-workspace actions (list, suspend, restore and delete workspaces) are gone from
  the `ops` function. What remains is for whoever holds the AWS account: status, naming an administrator when none
  is left, and running the clean-up. Naming an administrator is audited as done from the AWS account.
- **Installed from a checkout.** `./install.sh` and `pnpm ac install | upgrade | uninstall` deploy the CDK app from
  the code the organisation cloned. Nothing is published for it and nothing is sent to the maintainers. Uninstalling
  keeps the data unless the person asks twice for it to be erased.
- **The demo is the exception.** It is hosted by the maintainers, holds only made-up data, and keeps many temporary
  workspaces apart.

The local server keeps several organisations and test people by default, for development; `--installed` runs it as
an installation does.

Microsoft sign-in is a later option.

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
it. The maintainers' demo is deployed from a candidate, never a branch. An organisation installs from its own
checkout. Public CI holds no cloud credentials.

## Code comes from the maintainers only, and there is no sign-off
The code is public so that anyone can read what it does and run it. It is a free tool maintained by one company, not
a community project: pull requests are limited to collaborators and ideas come in as issues. If outside contributions are ever
accepted, bring a sign-off or a contributor agreement back first.

## Toolchain
pnpm workspaces with exact versions and a committed lockfile. TypeScript 6.0.x, until the lint tools support 7.
Types and schemas are generated by `pnpm generate`, and a test fails if they are stale.

## Charts are drawn at their measured size
A chart is drawn in the pixel size of its container, and changes form instead of clipping or shrinking its text.
Every chart has a keyboard readout and the same data as a table.

## The register opens as use-case cards
The card is how an owner and an approver recognise a use of AI, so the Use cases page shows cards first and a list
on request (the choice is kept in the browser, not on the server). A use case's own page opens with the same card,
and the fields the card shows are not repeated below it. The card shows the last whole month's figures, because
people record a month once it is over. So that a card needs no extra request per use case, the list carries what
each use case is for and which roles have signed its latest approval request (roles and decisions only).

## The API calls its function under one permission
AWS keeps the permissions of a function in one policy of at most 20,480 bytes. A permission per route did not fit
once there were more than about fifty routes, so the stack grants one, for any route under `/api/` of this API
and no other. Every route still has the sign-in check; the permission only says that this API may call this function.
