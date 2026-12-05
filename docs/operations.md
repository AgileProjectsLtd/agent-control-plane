# Operations

What there is to run, and what an operator of the service can do. **The service is not open yet**: its stacks have
not been deployed, and only the [demo](demo.md) runs on AWS (see [status](overview.md#status)). Day-to-day use of the
register is in the console and the [reference](reference.md).

## What a new organisation does

A person creates an account with an email address and a password, confirms the address with a code, then names their
organisation and chooses its currency. That creates the workspace, with every rule at its default, no budget and one
business unit ("Whole organisation"). They hold every role, and a short checklist takes them through the first steps.

Colleagues are invited by email address and role. **No email is sent**: the inviter tells them, and the invitation is
waiting when they sign in with that address. It lapses after 30 days.

## Deploying

The CDK app in `infra/cdk` defines three stacks: foundation, application and console. `pnpm synth` builds them, and
tests check the result. A deployment starts empty; each workspace is set up when someone creates it.

| Function | Runs when | Purpose |
|---|---|---|
| `api` | Any `/api/v1` request | The product API |
| `ops` | Invoked directly with AWS credentials; it has no web address | Operator actions (below) |
| `housekeeping` | Once a day | Erases the data of deleted workspaces |

Options (CDK context, `-c key=value`):

| Option | Default | Meaning |
|---|---|---|
| `installationName` | `acp` | Names the stacks and resources |
| `mfa` | `optional` | `optional` or `required`; authenticator app only |
| `sesFromEmail`, `sesRegion` | not set | Send sign-up and password emails through Amazon SES from an address already verified there |
| `domainName`, `certificateArn` | not set | Serve the console on your own domain |
| `logRetentionDays` | 30 | How long logs are kept |

Know before deploying:

- Sign-up is open to anyone with an email address, with no firewall in front of it.
- Without `sesFromEmail`, the sign-in service's built-in sender is used, which sends about 50 emails a day: enough
  to try the product, not to run it.
- With `mfa=optional`, enrolling an authenticator app from the sign-in pages has not been tested.
- The tables, the bucket and the sign-in accounts are kept when a stack is deleted. Every table can be recovered to
  any point in the last 35 days.
- There is no backup, restore or upgrade command, and no supported way to move data between versions.

Every merge to `main` builds a release candidate (the Lambda bundles, the templates, a list of components and a
manifest of hashes) and attests the commit that produced it. Nothing is published. `pnpm ac verify-release` checks a
candidate against its manifest.

## Operator actions

Invoked on the `ops` function. They act across every workspace, so access to this function is access to every
organisation's data.

| Action | What it does |
|---|---|
| `list-workspaces` | Each workspace's id, name, status and dates. Nothing from its register or about its people |
| `suspend-workspace` | Blocks all access to one workspace; its data is kept |
| `restore-workspace` | Lifts a suspension |
| `delete-workspace` | Marks a workspace for deletion, as its administrator could |
| `purge` | Runs the daily clean-up now |

## Deleting a workspace

An administrator deletes their workspace in Settings by typing its name. Access ends at once for everyone. The next
clean-up erases everything the workspace owned and leaves a record that a workspace with that id existed, without
its name. This cannot be undone from the console. An operator could restore the tables to an earlier time, which
affects every workspace.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| 400 `workspace_required` | The person belongs to several workspaces, or none, and the request named none | Choose a workspace; the console sends its id in `x-acp-workspace` |
| 404 "workspace not found" for a workspace that exists | The person is not a member, or the workspace is suspended or deleted | An administrator checks People; an operator checks the workspace's status |
| An invitation does not appear | The colleague signed in with a different address, has not confirmed it, or the invitation lapsed | Invite the address they use |
| 409 `rule_blocked` | A switched-on rule stops this step; the reply names it | Do what the rule asks, or the Compliance lead switches it off |
| 403 `self_approval_forbidden` | Signing your own request, or validating your own benefit | Ask a colleague; someone working alone can switch the rule off, which is audited |
| 409 on saving | Someone else saved first, or an approval request is open on the card | Reload and try again; withdraw the request to change the card |
| 503 `config_unavailable` | Storage could not be reached, or a workspace's settings failed a check | Read the function's logs; try again |
