# Overview

Agent Control Plane (ACP) is a register and control desk for the AI an organisation uses. It is one place to list
every AI use case, name who owns it, approve it, and record what it costs and what it delivers.

It covers AI that is bought as well as AI that is built: licences, features inside applications already in use,
public tools staff found for themselves, agents, and things made in-house.

**ACP records and reports; it never runs an AI tool.** It calls no model. Almost everything in it is entered by the
people who own each use case. The one connection is to AI agents in the AWS account it is installed in: it finds
them, reads how often they are used, and switches one off when a person pauses its use case
([coverage](#coverage-declared-connected-enforced)).

**You run it yourself.** It is installed in your organisation's own AWS account, one installation for one
organisation. Nobody hosts it for you, and your data goes nowhere else (see [Install](install.md)).

## How it is used

1. **Install it and name your organisation.** Someone with access to your AWS account [installs it](install.md) and
   names the first administrator. That person signs in, names the organisation and holds every role until they
   invite colleagues. Nobody can create their own account: everyone else joins by invitation.
2. **List what you use.** Each use case gets a card: what it is, who provides it, who owns it, what it is for, the
   kinds of information it handles and how risky it is. Type them in, or import a spreadsheet.
3. **Decide.** An idea is assessed, then approved. The rules you switch on decide who must sign.
4. **Switch on and off.** An approved use case goes live. It can be paused, with a reason, and later retired. For a
   use case linked to an agent in your AWS account, pausing switches the agent off. For everything else it is a
   record.
5. **Record cost and usage.** Once a month, one figure per use case, from the bill or the provider's report. For a
   linked AWS agent, how often it was used is read from AWS; cost is still typed in.
6. **Record value.** Owners enter benefits. Finance validates each one before it counts.
7. **Look.** The Chief executive, Finance, IT and Compliance each have a view, and every change is in the audit
   trail.

Who may do each step is set by six fixed [roles](reference.md#roles). The detail of each step is in the
[reference](reference.md).

## Coverage: declared, connected, enforced

Each entry carries a label that says how far ACP reaches into it.

| Label | Meaning | Available |
|---|---|---|
| `declared` | Recorded here by its owner. Nothing is checked against the tool. | Yes: every entry starts here |
| `connected` | Linked to an agent ACP found in your AWS account. Its state and how often it is used are read from AWS. | AWS agents only |
| `enforced` | As connected, and pausing or retiring the entry switches the agent off at AWS. | AWS agents only |

An entry moves off `declared` in one way only: a person links it to an agent that ACP itself found in the AWS
account. Typing "AWS" into a card changes nothing. "Connected coverage" on the IT view is the share of entries that
are linked.

### AWS agents

ACP looks in the AWS account it is installed in, in the install region and any others you name, for two things:
**Amazon Bedrock agents** and **Amazon Bedrock AgentCore runtimes**. It looks once a day and when the IT lead or an
administrator chooses "Refresh now". Nothing else is found: not AI in another AWS account, not a model called
directly, not anything outside AWS.

- **Find.** The "AWS agents" page lists what it found. An agent nobody has listed is flagged there and on the IT
  view. One step adds it to the register (a person still says who owns it, what it is for and how risky it is) or
  links it to an entry that already exists.
- **Read.** For a linked entry, the number of requests each month is read from Amazon CloudWatch. **Cost is not
  read and not estimated.** A figure a person typed is kept; the reading is shown beside it
  ([reference](reference.md#cost-and-usage)).
- **Switch off and on.** Pausing or retiring a linked entry switches the agent off; resuming switches it back on.
  ACP then asks AWS what state the agent is in, and says "switched off" only if AWS reports it. A switch that fails,
  or works in part, is shown on the entry with a "Try again" button, and the decision stays recorded. The daily
  check reports any paused entry whose agent is taking requests again.

**What "switched off" means.** AWS refuses new requests to the agent. Work already under way may finish. Code that
calls a model directly, without going through the agent, is not stopped, and neither is anything outside this AWS
account. People decide and ACP applies the decision: nothing is switched off automatically, by a rule or a budget.

At install you choose how far this goes: `full` (find, read, switch; the default), `read-only` (find and read) or
`off` ([install options](install.md#options)).

### Everything else

For an entry that is not linked to an AWS agent:

- **Pausing a use case does not switch anything off.** It records the decision and tells you to switch the tool off
  with its provider or owner. Retiring is the same.
- **A rule applies inside the register.** It can stop a step here, or send an approval to a role. It cannot stop a
  person using a tool. A rule about behaviour outside the register is labelled *declared policy*: entries that break
  it are flagged, and nothing is stopped.
- **A budget is a line on a report, not a spending cap.** That is true of linked entries too.
- **Cost and usage are what people recorded.** They are not read from a provider or checked against a bill.
- **ACP does not find AI that nobody has listed**, apart from agents in its own AWS account.

Also not built: connections to Microsoft 365, Azure or any other provider (Azure would need a credential for your
Azure tenant stored in the installation, which nothing here does yet); AI in a second AWS account; Microsoft
sign-in; email beyond the one that gives an invited colleague a temporary password (nothing notifies an approver);
reading Excel workbook files (the import takes CSV, or rows pasted from a spreadsheet).

## Architecture

![Inside Agent Control Plane: a console and an API in front of the register, approvals, rules, cost and usage, benefits, reporting and audit, for one organisation, stored in DynamoDB and S3 in its own AWS account. Nothing in it calls or hosts an AI tool.](images/whats-inside.svg)

Everything runs in your own AWS account, in one region. People use the console. The console uses one API,
`/api/v1`, and every caller is a signed-in person (Amazon Cognito: email and password, with an authenticator app as
an option). Accounts are made by invitation only.

An installation holds one organisation, in one workspace. Everything the organisation owns is stored under that
workspace's own key prefix. On every request the API checks that the caller is a member, then gives the code that
answers storage that can reach nothing else (see [how the register is protected](security.md#tenant-isolation)).

Everything is serverless and almost all of it is priced by use: API Gateway, five Lambda functions (the API, the
actions for your AWS administrator, a daily clean-up, the connection to AWS agents and its daily check), four
DynamoDB tables, S3, Cognito and a console served by CloudFront. No function has permission to call a model. The
views are computed when asked for.

The connection to AWS agents is one small function, and it is the only one that holds permission to look at or
switch an agent. It can reach none of your records. The API and the daily check can only ask it one of five things:
list, read usage, read state, switch off, switch on ([what it may do](security.md#the-connection-to-aws-agents)).
Installed with `--agent-control off`, neither function exists.

The code layout is in the [notes for coding agents](../AGENTS.md).

## Status

Pre-release (0.1.0). Free: there is no paid plan and no hosted service. AWS bills your own account for what your
installation uses.

| Item | State |
|---|---|
| Tests (unit, integration, security, browser) | Run on every change |
| Local server | Works, on in-memory storage |
| Demo | Live at [agentcontrolplane.app/demo](https://agentcontrolplane.app/demo/). It runs this code on AWS (the console, the services and the DynamoDB and S3 storage code) from an attested release candidate. Not load-tested |
| Installing in your own AWS account | Built: [install, upgrade and uninstall](install.md) commands. **Not yet run in a real AWS account.** Its stacks (foundation, console, application) build and are checked as templates, and the commands are tested against a stand-in for AWS |
| Sign-in (Cognito) with accounts made by invitation, the invitation email, the AWS administrator's actions and the daily clean-up | Not yet run on AWS: the demo does not use them |
| The connection to AWS agents (find, read usage, switch off and on) | Built. **Not yet run against a real AWS account.** It is tested against a simulated AWS account and against stand-ins for the AWS clients, and its permissions are checked in the templates. Whether AWS behaves as its documentation says has not been tried. Amazon Bedrock Agents is closed to AWS accounts that were not already using it, so that half may be untestable for a new customer |
| Upgrading | Deploys newer code onto the same data. There is no data migration |
| Backup and restore | Export from the console, and AWS's own 35-day recovery of the tables. No restore command |
| Independent security review | None yet |

## Compatibility

Node.js `>=22.13` for the build, the CLI and the local server. Lambda runs `nodejs24.x`. AWS CDK: aws-cdk-lib
2.278.0 with CLI 2.1149.0. The console is tested in Chromium and should work in current Firefox and Safari.
