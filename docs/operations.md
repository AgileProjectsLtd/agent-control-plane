# Operations

Looking after an installation in your own AWS account. Installing, upgrading and uninstalling are in
[Install](install.md). Day-to-day use of the register is in the console and the [reference](reference.md).

**None of this has been run in a real AWS account yet**: only the [demo](demo.md) runs on AWS (see
[status](overview.md#status)).

## Who does what

| Person | What they do | With what |
|---|---|---|
| Your AWS administrator | Installs, upgrades, uninstalls, recovers access | A terminal signed in to the AWS account: `./install.sh` and `pnpm ac` |
| The first administrator, named at install | Sets the organisation up, invites colleagues | The console |
| Everyone else | Joins by invitation and uses the register | The console |

There is no service operator: nobody outside your organisation has any part in this.

## Starting

The first administrator signs in with the temporary password they were emailed, then names the organisation and
chooses its currency. That creates the workspace, with every rule at its default, no budget and one business unit
("Whole organisation"). They hold every role, and a short checklist takes them through the first steps.

Colleagues are invited by email address and role. Each is emailed a temporary password and finds the invitation
waiting when they sign in ([what they receive and do](install.md#signing-in-and-inviting-colleagues)). Nobody can
create their own account, and an installation holds one organisation: a second is refused.

## What runs

Three stacks (foundation, console, application), built by the CDK app in `infra/cdk`. `pnpm synth` builds them
without contacting AWS, and tests check the result.

| Function | Runs when | Purpose |
|---|---|---|
| `api` | Any `/api/v1` request | The product API |
| `ops` | Invoked directly with AWS credentials; it has no web address | The commands below |
| `housekeeping` | Once a day | Erases the data of a deleted organisation |
| `agents` | Invoked by `api` and `agent-sync` only | The connection to AWS agents: list, read usage, read state, switch off, switch on. The only function with permission over agents |
| `agent-sync` | Once a day | Looks at AWS agents again, reads usage for linked entries and flags any that no longer match |

The last two are not created with `--agent-control off`. Each function has a log group in CloudWatch
(`/aws/lambda/acp-<name>-api` and so on). There are alarms on errors from `api`, `housekeeping` and `agent-sync`.
The alarms notify nobody until you subscribe someone to them.

Know before relying on it:

- Without `--ses-from-email`, the sign-in service's built-in sender is used, which sends about 50 emails a day.
- With `--mfa optional`, enrolling an authenticator app from the sign-in pages has not been tested.
- There is no web application firewall in front of the sign-in page or the API.
- There is no restore command and no supported way to move data between versions
  ([backing up and recovering](install.md#backing-up-and-recovering)).

## Commands for your AWS administrator

Run from the checkout, signed in to the AWS account. Anyone who can run these can already read everything in the
account, so they are a way back in, not a way around a control.

| Command | What it does |
|---|---|
| `pnpm ac status` | The stacks, the console address, the version, the administrator named at install, and whether the organisation has been set up |
| `pnpm ac admin --email <address>` | Gives that person an account and an administrator invitation to accept, or makes them an administrator at once if they are already a member. Use it when the only administrator has left, or the first temporary password lapsed. Recorded in the audit trail as done from the AWS account |
| `pnpm ac install`, `upgrade`, `uninstall` | See [Install](install.md) |

The `ops` function also takes `purge`, which runs the daily clean-up now. It has no command; invoke the function
with `{"action":"purge"}` if you need it.

To change the first administrator before the organisation is set up, run install again with a new `--admin-email`.

## Deleting the organisation

An administrator deletes the organisation in Settings by typing its name. Access ends at once for everyone. The next
clean-up erases everything it owned and leaves a record that it existed, without its name. This cannot be undone
from the console. The first administrator can then set a new organisation up.

To remove the installation itself, see [uninstalling](install.md#uninstalling).

## Trying it out on AWS

`scripts/trial/aws-trial.sh` tries the whole thing in a real AWS account and writes down what happened: it installs
under a name of its own (`acptrial`), checks what was created, asks you to check what only a person can (the emails,
signing in, inviting someone), tries the connection to AWS agents, upgrades, uninstalls, installs again, then erases
everything and looks for anything left behind.

```bash
git clone https://github.com/AgileProjectsLtd/agent-control-plane.git
cd agent-control-plane
scripts/trial/aws-trial.sh all --admin-email you@your-organisation.example --second-email you+colleague@your-organisation.example --region us-east-1
```

- **Where.** A spare AWS account is best, because that is what a new organisation has: nothing prepared, nothing
  else in it. An account you already use works too; the trial only touches what carries its own name. Add
  `--profile <name>` to use a named sign-in.
- **How long, and what it costs.** Allow an hour and a half, most of it waiting for AWS. AWS bills the account a
  few cents. Everything is removed at the end except the `CDKToolkit` stack.
- **Email.** Use addresses whose mail you can read: the temporary passwords arrive there.
- **Test agents.** It makes two throw-away agents and removes them again: an AgentCore runtime that answers "pong"
  and calls no model, and a Bedrock agent on Amazon Nova Micro. AWS only lets accounts that already used Bedrock
  Agents create one; elsewhere that half is recorded as blocked. The product never calls an agent. The trial script
  does, a few times, to see that a request is refused while the agent is switched off.
- **Steps.** `all` runs them in order. Each can be run alone, and run again: `preflight`, `plan`, `install`,
  `checks`, `people`, `agents`, `usage`, `upgrade`, `uninstall`, `reinstall`, `erase`, `leftovers`, `report`. If
  something fails part-way, `scripts/trial/aws-trial.sh erase` clears up.
- **The result.** `.acp/trial/report.md`: one line for each check, as PASS, FAIL, SKIP or BLOCKED, with the account
  number and email addresses left out. The logs of each command are beside it.

It does not try: restoring tables to a point in time, your own domain, sending through Amazon SES, requiring an
authenticator app, or moving data between two different versions.

## For maintainers: release candidates

Every merge to `main` builds a release candidate (the Lambda bundles, the templates, a list of components and a
manifest of hashes) and attests the commit that produced it. Nothing is published. `pnpm ac verify-release` checks a
candidate against its manifest. The public demo is deployed from a candidate; an installation is deployed from your
checkout.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| The invitation email does not arrive | Junk mail, a mistyped address, or the daily limit of the built-in sender | Check junk mail; withdraw and invite again; consider `--ses-from-email` |
| "Temporary password has expired" | More than 7 days since the invitation | Withdraw the invitation and invite again. For the first administrator: `pnpm ac admin --email <address>` |
| Signed in, but "You have not been invited yet" | The account's address has no invitation, or the organisation has not been set up | An administrator invites exactly that address |
| 403 on setting the organisation up | The person is not the administrator named at install | `pnpm ac status` shows who is |
| 409 "this installation already has its organisation" | Someone tried to set up a second one | Ask an administrator for an invitation |
| 404 "workspace not found" | The person is not a member, or the organisation was deleted | An administrator checks People |
| An invitation does not appear | The invitation lapsed (30 days) or was withdrawn | Invite again |
| 503 on inviting, "could not be emailed" | The sign-in service refused or could not be reached; nothing was recorded | Try again; read the `api` function's logs |
| 409 `rule_blocked` | A switched-on rule stops this step; the reply names it | Do what the rule asks, or the Compliance lead switches it off |
| 403 `self_approval_forbidden` | Signing your own request, or validating your own benefit | Ask a colleague; someone working alone can switch the rule off, which is audited |
| 409 on saving | Someone else saved first, or an approval request is open on the card | Reload and try again; withdraw the request to change the card |
| 503 `config_unavailable` | Storage could not be reached, or a workspace's settings failed a check | Read the function's logs; try again |
