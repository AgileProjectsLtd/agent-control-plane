# Overview

Agent Control Plane (ACP) is a register and control desk for the AI an organisation uses. It is one place to list
every AI use case, name who owns it, approve it, and record what it costs and what it delivers.

It is for organisations of one to three thousand people with no AI team: a hospital, a school, an aged-care provider,
a grower. Most of their AI is bought, not built: licences, features inside applications they already use, and public
tools staff found for themselves.

**ACP records and reports; it never runs an AI tool.** It calls no model and is not connected to any provider.
Everything in it is entered by the people who own each use case.

## How it is used

1. **Sign up and name your organisation.** That creates your workspace. You hold every role until you invite
   colleagues.
2. **List what you use.** Each use case gets a card: what it is, who provides it, who owns it, what it is for, the
   kinds of information it handles and how risky it is. Type them in, or import a spreadsheet.
3. **Decide.** An idea is assessed, then approved. The rules you switch on decide who must sign.
4. **Switch on and off.** An approved use case goes live. It can be paused, with a reason, and later retired.
5. **Record cost and usage.** Once a month, one figure per use case, from the bill or the provider's report.
6. **Record value.** Owners enter benefits. Finance validates each one before it counts.
7. **Look.** The Chief executive, Finance, IT and Compliance each have a view, and every change is in the audit
   trail.

Who may do each step is set by six fixed [roles](reference.md#roles). The detail of each step is in the
[reference](reference.md).

## Coverage: declared, connected, enforced

Each entry carries a label that says how far ACP reaches into it.

| Label | Meaning | Available |
|---|---|---|
| `declared` | Recorded here by its owner. Nothing is checked against the tool. | Yes: every entry today |
| `connected` | Activity and cost are read from the provider. | Not yet |
| `enforced` | A decision made here is applied at the provider. | Not yet |

No connection to a provider exists, so every entry is `declared` and "Connected coverage" on the IT view is 0%.

What that means:

- **Pausing a use case does not switch anything off.** It records the decision and tells you to switch the tool off
  with its provider or owner. Retiring is the same.
- **A rule applies inside the register.** It can stop a step here, or send an approval to a role. It cannot stop a
  person using a tool. A rule about behaviour outside the register is labelled *declared policy*: entries that break
  it are flagged, and nothing is stopped.
- **A budget is a line on a report, not a spending cap.**
- **Cost and usage are what people recorded.** They are not read from a provider or checked against a bill.
- **ACP does not find AI that nobody has listed.**

Also not built: connections to Microsoft 365, AWS or any other provider; Microsoft sign-in; email of any kind (an
invitation is shown to a colleague when they sign in, and nothing notifies an approver); reading Excel workbook
files (the import takes CSV, or rows pasted from a spreadsheet).

## Architecture

![Inside Agent Control Plane: a console and an API in front of the register, approvals, rules, cost and usage, benefits, reporting and audit, each organisation in its own workspace, stored in DynamoDB and S3. Nothing in it calls, hosts or switches off an AI tool.](images/whats-inside.svg)

People use the console. The console uses one API, `/api/v1`, and every caller is a signed-in person (Amazon Cognito:
email and password, with an authenticator app as an option).

One service holds many organisations. Each has a workspace, and everything it owns is stored under that workspace's
own key prefix. On every request the service checks that the caller is a member, then gives the code that answers
storage that can reach nothing else (see [tenant isolation](security.md#tenant-isolation)).

Everything is serverless and pay-per-use: API Gateway, three Lambda functions (the API, operator actions and a daily
clean-up), four DynamoDB tables, S3, Cognito and a console served by CloudFront. No function has permission
to call a model. The views are computed when asked for.

The code layout is in [`AGENTS.md`](../AGENTS.md).

## Status

Pre-release (0.1.0). Free: there is no paid plan.

| Item | State |
|---|---|
| Tests (unit, integration, security, browser) | Run on every change |
| Local server | Works, on in-memory storage |
| Demo | Live at [agentcontrolplane.app/demo](https://agentcontrolplane.app/demo/). It runs this code on AWS (the console, the services and the DynamoDB and S3 storage code) from an attested release candidate. Not load-tested |
| Service to sign up to | **Not open.** Its stacks (foundation, application, console) build, and have not been deployed |
| Sign-up and sign-in (Cognito), the operator actions and the daily clean-up | Not yet run on AWS: the demo does not use them |
| Installing it yourself | Not supported: there is no upgrade, backup or restore command |
| Independent security review | None yet |

## Compatibility

Node.js `>=22.13` for the build, the CLI and the local server. Lambda runs `nodejs24.x`. AWS CDK: aws-cdk-lib
2.278.0 with CLI 2.1149.0. The console is tested in Chromium and should work in current Firefox and Safari.
