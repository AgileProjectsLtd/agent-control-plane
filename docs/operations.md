# Operations

What there is to run, and what an operator of the service can do. **Nothing in this version has been deployed to or
verified on AWS**, and no hosted service is live (see [status](overview.md#status)). Day-to-day use of the register
(cards, approvals, rules, budgets, figures) is in the console and described in the [reference](reference.md).

## What a new organisation does

1. A person creates an account: email address and password, confirmed by a code sent to that address by the sign-in
   service. An authenticator app is optional unless the deployment requires it.
2. They name their organisation and choose its currency. That creates the workspace, with every rule at its default,
   no budget limits and one business unit ("Whole organisation"). They hold every role.
3. A short checklist walks them through: organisation details, a first use case, the rules, a budget, inviting a
   colleague.
4. Colleagues are invited by email address and role. **The service sends no email**: the inviter tells them, and the
   invitation is waiting when they sign in with that address. It lapses after 30 days.

## Deploying

The CDK app in `infra/cdk` defines three stacks (foundation, application, console). They synthesise (`pnpm synth`) and
are covered by assertion tests, but have not been deployed in this version. There is nothing to seed: a deployment
starts empty and each workspace is set up when someone creates it.

| Function | Trigger | Purpose |
|---|---|---|
| `api` | API Gateway, every `/api/v1` route | The product API |
| `ops` | `lambda:InvokeFunction` only; no HTTP route | Operator actions (below) |
| `housekeeping` | Daily schedule | Removes the data of workspaces that have been deleted |

Deployment options (CDK context, `-c key=value`):

| Option | Default | Meaning |
|---|---|---|
| `installationName` | `acp` | Names the stacks and resources |
| `mfa` | `optional` | `optional` or `required`; authenticator app only |
| `sesFromEmail`, `sesRegion` | not set | Send sign-up and password emails through Amazon SES from an address already verified there |
| `domainName`, `certificateArn` | not set | Serve the console on your own domain |
| `logRetentionDays` | 30 | CloudWatch log retention |

Sign-up is open to anyone with an email address, with no firewall in front of it. Without `sesFromEmail` the sign-in
service's built-in sender is used, which sends about 50 emails a day: enough to try the product, not to run it.
With `mfa=optional`, enrolling an authenticator from the sign-in pages has not been tested.

State tables and the bucket are retained when a stack is deleted. Point-in-time recovery is on for every table.
There is no backup, restore or upgrade command in this version, and no upgrade path from an earlier version: the
tables and their indexes changed, earlier data cannot be read, and an in-place stack update is expected to fail.
Deploy a fresh installation; the earlier one's retained tables are removed by hand.

`pnpm ac release` builds a release candidate (Lambda bundles, templates, SBOM and a manifest of hashes) from a clean
tree and never publishes; `pnpm ac verify-release` checks a candidate directory against its manifest.

## Operator actions

Invoked on the `ops` function with IAM credentials. They act across workspaces, so access to this function is access
to every organisation's data.

| Action | What it does |
|---|---|
| `list-workspaces` | Workspaces with their status, creation date and counts. No register content |
| `suspend-workspace` | Blocks all access to one workspace; its data is kept |
| `restore-workspace` | Lifts a suspension |
| `delete-workspace` | Marks a workspace for deletion, as its administrator could |
| `purge` | Runs housekeeping now |

## Deleting a workspace

An administrator deletes their workspace in Settings by typing its name. Access ends immediately for everyone. The
next housekeeping run deletes every item and object the workspace owned and leaves a record that a workspace with
that id existed and when it was deleted, without its name. It cannot be undone from the console; within the database
recovery window an operator could restore the tables to an earlier time, which affects every workspace.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| 400 `workspace_required` | The request named no workspace and the person belongs to none, or to several | Choose a workspace; the console sends its id in `x-acp-workspace` |
| 404 "workspace not found" for a workspace that exists | The person is not a member, was removed, or the workspace is suspended or deleted | An administrator of the workspace checks People; an operator checks its status |
| An invitation does not appear | The colleague signed in with a different address, has not confirmed their address, or the invitation lapsed | Invite the address they actually use |
| 409 `rule_blocked` | A switched-on rule stops this step; the response names it | Do what the rule asks (name an owner, get approval), or someone with the Compliance role switches it off |
| 403 `self_approval_forbidden` | Signing your own request, or validating your own benefit | Ask a colleague; a person working alone can switch the rule off, which is audited |
| 409 on saving a card, rules, budgets or organisation | Someone else saved first | Reload and try again |
| 409 "waiting for approval" on saving a card | An approval request is open | Withdraw the request, change the card, ask again |
| 503 `config_unavailable` | Storage unreachable, or a workspace's settings failed verification | Check the function's logs; retry |
| Cost and usage are empty | Nobody has recorded figures for the period | Enter them under Cost and value |
