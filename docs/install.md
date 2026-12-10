# Install

Agent Control Plane is a tool you run in **your own AWS account**. One installation serves one organisation. Nobody
hosts it for you, there is nothing to sign up to, and nothing is sent to the maintainers.

## What you need

- **An AWS account that your organisation owns.** A separate account for this is tidy, not required.
- **Someone who can sign in to that account as an administrator.** Installing creates roles and other resources, so
  it needs wide permissions. Use a normal administrator sign-in: the commands refuse the account's root user.
- **The email address of the first administrator.** This person sets the organisation up and invites
  everyone else. It can be the installer or someone else.
- **A terminal with Git and Node.js 22.13 or newer.** AWS CloudShell (the terminal icon in the AWS console) has Git and
  is already signed in; check `node --version` there. On your own computer you also need the AWS CLI signed in to the
  account.
- **About 1 GB of free disk** for the dependencies and the build. CloudShell's home folder holds 1 GB in all.

Allow about half an hour, most of it waiting for AWS.

## Steps

1. Open a terminal. In CloudShell, first choose the AWS region you want your data kept in (top right of the console).
2. Get the code and start the installer, with the first administrator's address:

   ```bash
   git clone https://github.com/AgileProjectsLtd/agent-control-plane.git
   cd agent-control-plane
   ./install.sh --admin-email you@your-organisation.example
   ```

   On your own computer, add `--region <region>` and, if you use named sign-ins, `--profile <name>`.
3. Read what it shows: the account, the region, the administrator and everything it will create. Answer `y` to go
   ahead. Nothing is changed before that. Add `--dry-run` to see the plan and stop.
4. If the account has never been used with the AWS CDK, it asks to prepare it (this creates AWS's own `CDKToolkit`
   stack: a bucket and a few roles). Say yes, or pass `--bootstrap`.
5. Wait. It fetches the dependencies, builds, and creates three CloudFormation stacks.
6. At the end it prints **the console address**, and the first administrator is emailed a temporary password.

The first administrator opens the address, signs in, chooses a password, then names the organisation and its
currency. They hold every role until they invite colleagues.

If a step fails, CloudFormation undoes the stack that failed and no data is deleted. Fix what was reported and run
the same command again; `./install.sh status` shows what is there. If a first install failed part-way and the retry
says a table or bucket "already exists", the failed attempt left an empty one behind: clear it with
`pnpm ac uninstall --delete-data`, then install again.

## Options

Give these to `./install.sh` (or `pnpm ac install`). They are remembered for upgrades.

| Option | Default | Meaning |
|---|---|---|
| `--admin-email <address>` | asked for | The first administrator. Required |
| `--name <name>` | `acp` | Names the stacks and resources. Change it only to run two installations in one account |
| `--region <region>` | your shell's region | Where the data is kept |
| `--profile <name>` | none | A named AWS sign-in on your own computer |
| `--domain <name>` with `--certificate-arn <arn>` | none | Serve the console on your own address. The certificate must be in AWS Certificate Manager in `us-east-1`. You create the DNS record yourself; the installer tells you what to point it at and never changes DNS |
| `--ses-from-email <address>`, `--ses-region <region>` | none | Send the emails through Amazon SES from an address you have already verified there |
| `--mfa optional` or `required` | `optional` | Whether everyone must use an authenticator app |
| `--agent-control full`, `read-only` or `off` | `full` | What ACP may do with AI agents (Amazon Bedrock agents and AgentCore runtimes) in this AWS account. `full`: find them, read how often they are used, estimate what that use costs at AWS's public list prices, and switch one off and on when a person pauses or resumes its use case. `read-only`: find, read and estimate only. `off`: nothing, and every entry stays "declared" |
| `--agent-regions <region,region>` | the install region | Where to look for agents. Up to 10 regions |
| `--agent-tag <key=value>` | none | With `full`: switch only agents that carry this tag at AWS. The rest can still be found and read |
| `--log-retention-days <n>` | `30` | How long logs are kept |
| `--bootstrap` | asks | Allow preparing the account for the AWS CDK |
| `--dry-run` | | Show the plan and change nothing |
| `--yes` | | Do not ask before going ahead |

Without `--ses-from-email`, emails come from the sign-in service's own sender, which sends about 50 a day and may
land in junk mail. That is enough for a small organisation.

## What it creates

Three CloudFormation stacks, in the one region you chose:

| Stack | What is in it |
|---|---|
| `<name>-foundation` | Your data: four DynamoDB tables and a private S3 bucket of documents; and sign-in: an Amazon Cognito user pool with its sign-in pages, and one small function that writes the words of the emails Cognito sends (it has no permission to anything) |
| `<name>-console` | The console: a private S3 bucket served through a CloudFront distribution |
| `<name>-application` | The API (API Gateway) and five Lambda functions: the API, the actions for your AWS administrator, a daily clean-up, the connection to AWS agents and its daily check. A log group for each, and three error alarms. With `--agent-control off` there are three functions and two alarms |

Each function has its own role, limited to this installation's tables, bucket and user pool. No users or access keys
are created. Nothing here can call an AI model or run an AI tool.

**What it can do in your account beyond its own resources.** Only this: one function may list the Bedrock agents and
AgentCore runtimes in the account, read their request counts from CloudWatch and, with `full`, make one refuse or
accept requests. It cannot run an agent, change IAM, or create or delete anything. The exact permissions, and what
could go wrong with them, are in [security](security.md#the-connection-to-aws-agents). Nothing connects to any
other AI provider.

An upgrade from a version without this connection adds it as `full`. The plan says so before you agree; pass
`--agent-control read-only` or `off` to turn it down.

## What it costs

- **We charge nothing.** There is no licence fee and no paid plan.
- **AWS bills your account** for what the installation uses: Lambda, API Gateway, DynamoDB, S3, CloudFront,
  CloudWatch and Cognito. Almost all of it is priced by use, and nothing runs when nobody is using it except the
  daily clean-up and the daily look at AWS agents (a few list and metric requests). Three CloudWatch alarms have a
  small fixed monthly price.
- **There is no typical monthly figure yet.** Look at AWS Cost
  Explorer after the first week, and set an AWS budget alert if you want a warning.

## Signing in and inviting colleagues

Nobody can create their own account. A stranger who finds the address sees a sign-in page and can do nothing with it.

**To invite a colleague**, an administrator opens People, enters the colleague's email address and their roles, and
sends them the console address (the page shows it to copy).

**What the colleague receives.** An email from Amazon Cognito, "You have been invited to your organisation's
Agent Control Plane", with their email address, a temporary password and a "Sign in" button that opens the console. The
temporary password works for 7 days. The email has no logo and no images. An invitation sent again by hand from
the AWS console has no button unless you installed with your own domain: it says to ask the person who invited
them.

**The sign-in pages** are Amazon Cognito's, in this product's colours. Their words and font are Cognito's own and
cannot be changed. They use Cognito's "Essentials" plan, which is the plan AWS gives a new user pool: it is priced
by the number of people who sign in in a month, with a free allowance far above a single organisation's use. Check
[Amazon Cognito pricing](https://aws.amazon.com/cognito/pricing/) for the current figures.

**What the colleague does.**

1. Opens the console address and chooses Sign in.
2. Enters their email address and the temporary password, then chooses a password of their own (12 characters or
   more, with upper case, lower case and a number). With `--mfa required` they also set up an authenticator app.
3. Accepts the invitation shown to them. They now have the roles they were given.

If the temporary password lapses, the administrator withdraws the invitation and invites the address again. An
invitation itself lapses after 30 days. Someone who forgets their password resets it from the sign-in page, with a
code sent by email.

No other email is sent: nothing notifies an approver or reminds an owner.

## Upgrading

```bash
git pull
./install.sh upgrade
```

This deploys the newer code onto the same installation with the options you chose. Your data stays where it is.

**There is no data migration.** This is a pre-release, so a newer version may not read everything an older one
stored. Before upgrading, export everything (Settings, as an administrator) and read what changed in the commits you
are pulling.

**An upgrade that changes the sign-in pages** (from a version before the pages took this product's colours) signs
everyone out once. For the few minutes between the first and second stack updating, the sign-in page may show an
error; it works again when the upgrade finishes.

## Backing up and recovering

- **Export.** An administrator can download everything ACP holds as one file (Settings, Export everything).
  It is a copy to keep and read. There is no command that loads an export back in.
- **The tables** can be restored by AWS to any moment in the last 35 days (DynamoDB point-in-time recovery). AWS
  restores into new tables; putting them in place of the old ones is manual work in the AWS console that this project
  has no command for and has not tried.
- **The documents bucket** keeps every version of every document and never overwrites one.
- **If the only administrator leaves**, whoever holds the AWS account gives someone an administrator account:

  ```bash
  pnpm ac admin --email someone@your-organisation.example
  ```

  They are emailed a temporary password and find an administrator invitation waiting (someone who is already a
  member becomes an administrator at once). It is recorded in the audit trail as done from the AWS account.
- **If the organisation was deleted in Settings**, its data is erased by the next daily clean-up and cannot be brought
  back from the console. The first administrator can then set a new organisation up.

## Uninstalling

```bash
./install.sh uninstall
```

You type the installation's name to confirm. This removes the console, the API, and the functions and their logs, all but the one named below. Nobody
can sign in or use ACP afterwards.

**Your data is kept**: the `<name>-foundation` stack stays, with the tables, the documents bucket and the sign-in
accounts. The small function that writes the sign-in emails (`acp-<name>-messages`) and its log stay with it,
because the sign-in accounts use it. AWS goes on billing for the storage. Installing again under the same name brings everything back, at a
new console address unless you use your own domain.

To erase the data as well, for good:

```bash
pnpm ac uninstall --delete-data
```

It asks a second time, and then deletes the tables (and with them the 35 days of recovery), every version in the
bucket, and the sign-in accounts. This cannot be undone. The `CDKToolkit` stack is left alone, because other
projects in your account may use it.

## Where your data is

- **In your AWS account, in the region you chose, and nowhere else.** CloudFront serves the console's pages from its
  worldwide network; ACP's data is not stored there.
- **Nothing is sent to the maintainers or to anyone else.** There is no telemetry, no licence check and no call home.
  The installer downloads the project's dependencies from the public npm registry and talks to AWS; that is all.
- **Your AWS administrators can read and change everything.** That is true of anything you run in your own account.
  What ACP holds and never holds is in [data handling](security.md#data-handling).
