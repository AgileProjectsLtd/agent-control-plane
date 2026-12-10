# Security in detail

Who you are trusting, what ACP protects against, how ACP is protected, what data it holds, and how to
report a vulnerability. This is not a certification, and there has been no independent security review.

ACP is a list. It holds what people enter about their AI tools and, with one exception, is **not connected to
those tools**: it does not prevent, detect or stop what an AI tool does. The exception is
[AI agents in its own AWS account](#the-connection-to-aws-agents), which it can find and switch off (see
[coverage](overview.md#coverage-declared-connected-enforced)).

## Who you are trusting

ACP runs in **your own AWS account**. There is no hosted service and no third-party host: the maintainers have no
access to your installation, receive nothing from it and cannot reach it.

- **Your AWS administrators** can read, change and delete everything in it, as with anything in your account. They
  can also give someone an administrator account in ACP (`pnpm ac admin`); that is recorded in the audit
  trail.
- **AWS** runs the services it is built on.
- **The code** is what you cloned. The installer fetches its dependencies from the public npm registry at exact,
  pinned versions.

## Threat model

| Threat | What ACP does |
|---|---|
| A stranger getting in | Nobody can create their own account. Accounts are made only for the administrator named at install and for people an administrator invites. See [how ACP is protected](#tenant-isolation) |
| Doing more than your role allows | The server checks permission on every request |
| Signing in as someone else | Amazon Cognito sign-in with a verified email address, and an authenticator app as an option. The API accepts only Cognito access tokens, checked by API Gateway and again by the application |
| Joining uninvited | Only an account with the invited, verified email address can accept. An invitation lapses after 30 days and can be withdrawn. Only the administrator named at install can set the organisation up |
| Approving your own work | By default, the person who asks for an approval cannot sign it, and the person who enters a benefit cannot validate it. Switching either rule off is audited |
| Changing a card under an approver | A card cannot be changed while an approval is open. A later change to a higher risk, or to handle information about people, loses the approval |
| Losing every administrator | The last administrator cannot be removed. If they leave anyway, whoever holds the AWS account can name another |
| Tampering with cards or settings | Each version is stored under a hash of its content and never overwritten; hashes before and after a change are audited |
| Altering the audit trail | Events can only be added from the console and the API. Only deleting the whole organisation removes its trail |
| Hostile content in a card | Every field is checked against a schema. Notes are shown as plain text. Nothing in a card is run or given to a model |
| Web injection | Escaped output, requests accepted from one exact origin, and spreadsheet formulas neutralised in CSV exports |
| Abuse of the sign-in page | There is no way to sign up. Only an administrator can cause an email, and only to an address they invite. Size limits and API throttling apply; there is no web application firewall in front |
| Someone switching an AWS agent off or on who should not | Only a person who may pause that use case can cause it, and only for an agent the IT lead or administrator linked to it. Each switch, and what AWS then reported, is audited |
| An agent switched back on behind ACP's back | The daily check compares every linked entry with AWS and flags any that differ |
| The connection being used to do something else at AWS | The function that holds the permissions accepts six fixed requests and nothing else, and holds no permission to run an agent, call a model, change IAM, or create or delete anything. See [below](#the-connection-to-aws-agents) |
| Leaked secrets | No credentials are stored; request bodies are not logged; no function can read secrets or call a model |
| A compromised dependency | Exact pinned versions, licence and secret scans in CI, and a list of components (SBOM) in each release candidate |

Sign-in, membership checks, role checks and audit are fixed in code and cannot be switched off from the console.

**Out of scope.** Anyone with administrative access to your AWS account can read, change or delete ACP's
data, including its audit trail, and can switch any agent on again at AWS. ACP does not find AI nobody has listed
(apart from agents in its own AWS account), does not check that what an owner enters is true, and cannot stop a tool
whose use case is paused unless that tool is a linked AWS agent.

## The connection to AWS agents

Installed with `--agent-control full` (the default) or `read-only`, ACP may look at the AI agents in the AWS account
it runs in. One function, `acp-<name>-agents`, holds these permissions and no others. It has no access to
ACP's tables or bucket. The API and the daily check may only invoke it.

| It may | AWS actions | On |
|---|---|---|
| List agents | `bedrock:ListAgents`, `bedrock-agentcore:ListAgentRuntimes` | The account |
| Read a Bedrock agent's aliases | `bedrock:ListAgentAliases` | Agents in this account |
| Read a runtime and its access policy | `bedrock-agentcore:GetAgentRuntime`, `bedrock-agentcore:GetResourcePolicy` | Runtimes in this account |
| Read request counts, and the token counts and compute hours behind the cost estimate | `cloudwatch:ListMetrics`, `cloudwatch:GetMetricData` | The account (CloudWatch cannot be narrowed further) |
| Read AWS's public list prices | `pricing:GetProducts` | The public price list, the same for every AWS account (AWS offers nothing narrower). It shows nothing about this account |
| **`full` only:** read and set whether an alias accepts requests | `bedrock:GetAgentAlias`, `bedrock:UpdateAgentAlias` | Agent aliases in this account |
| **`full` only:** add and remove the switch-off statement | `bedrock-agentcore:PutResourcePolicy`, `bedrock-agentcore:DeleteResourcePolicy` | Runtimes in this account |
| **With `--agent-tag`:** read tags | `bedrock:ListTagsForResource`, `bedrock-agentcore:ListTagsForResource` | Aliases and runtimes |

It holds **no** permission to invoke an agent, a runtime or a model, **no** IAM permission of any kind, and none to
create, delete or change the code or instructions of an agent. It holds **no** permission to read your bill, Cost
Explorer or budgets: the [cost estimate](reference.md#estimated-cost-at-aws) is worked out from usage and public
prices. It is explicitly denied the access policies of
runtime endpoints, which it never needs. With `--agent-tag key=value`, the two switching permissions apply only to
aliases and runtimes that carry that tag. Tests on the generated templates check all of this.

**What switching off does.** AWS refuses new requests to the agent: a Bedrock agent's aliases are set to refuse
them, and an AgentCore runtime gets one statement in its access policy that denies every request. Work already under
way may finish. It does **not** stop code that calls a model directly without going through the agent, AI in another
AWS account, or anything outside AWS, and anyone with enough access to the AWS account can switch the agent on
again. The daily check reports that.

**If the function were misused**, by a fault in ACP or by someone who could invoke it, the most it could do is: list
the account's agents and read request counts and other CloudWatch metrics; read AWS's public price list; refuse requests to agents (an outage of
those agents until someone switches them on again); and take back a switch-off ACP made. Two things are wider than
ACP uses them. `bedrock:UpdateAgentAlias` could also point an alias at another version of the same agent, and the
two policy permissions could replace or delete a runtime's access policy, which could remove a restriction someone
else put there. The function's code does neither: it accepts only "list", "usage", "cost", "state", "switch off" and
"switch on" for an agent in this account, keeps an alias's routing as it found it, and keeps every statement in a
policy but its own. Choose `read-only` or `--agent-tag` if that is more than you want it to hold.

## Tenant isolation

How the one organisation's records are protected inside an installation. An installation holds a single
organisation, in one workspace. The code that keeps workspaces apart is still there and still tested; in your
installation it means that only members of your organisation reach its records.

- **No public sign-up.** The sign-in service will not sign anyone up. An account exists only for the administrator
  named at install and for each person an administrator has invited.
- **One organisation.** Only the administrator named at install can set the organisation up, once. A second
  organisation is refused.
- **Storage is narrowed before any handler runs.** A workspace's records live under its own key prefix. A handler
  receives storage that adds the prefix to everything it reads or writes, and has no access to the shared store.
- **One place chooses the workspace.** The router works out which workspace a request is for and checks that the
  caller is an active member, on every request. No handler takes a workspace id as a parameter.
- **No hints.** Someone who is signed in but not a member gets the same "not found" whether the organisation
  exists, was deleted or never existed.
- **Page cursors are tied to their workspace.** One from another workspace is rejected.
- **Deletion is by prefix.** Deleting a workspace ends access at once, and a daily job deletes everything under the
  prefix.
- **Tests attack it:** a stranger with an account but no invitation, a second organisation, another workspace's id
  in the header, a removed member, deleted workspaces, foreign cursors, and two workspaces with the same use-case id.

Everything is in one AWS account and one region, the ones you chose. Encryption uses AWS-managed keys, not a key of
your own.

## Data handling

- **Where it is.** In your AWS account, in the region you installed in. Nowhere else.
- **What it holds.** The list of use cases (names, providers, owners' names and email addresses, purposes, risk
  levels, labels for kinds of information), approvals and their comments, rule settings, budgets, monthly usage and
  cost figures, benefit claims and their evidence, members and invitations (email addresses and roles), and the audit
  trail. For AWS agents: each agent's name, identifier, region and state, and monthly request counts. Sign-in accounts (email address and password verifier) are in Amazon Cognito.
- **What it never holds.** Prompts, model output, documents an AI tool has processed, the information a use case
  handles (only a label such as "health"), or credentials for any provider.
- **Yours to take and to remove.** An administrator can export everything ACP holds, and delete the
  organisation. Database recovery copies remain for up to 35 days, and logs for their retention period. Deleting the
  organisation does not delete its members' sign-in accounts; [uninstalling with `--delete-data`](install.md#uninstalling)
  removes everything.
- **No telemetry.** Nothing is sent to the maintainers or any third party.
- **Email.** Amazon Cognito emails an invited person a temporary password, and a code to someone resetting a
  password. Nothing else is emailed. The words of those emails come from one small function that Cognito calls
  just before sending. It has no permission to anything in your account, calls no service, reads no data and logs
  nothing about the person. The emails contain no image, so opening one fetches nothing and tells nobody it was
  opened. The "Sign in" button in an invitation goes to your console's address; a password-reset email never takes
  a link from the request that caused it, because anyone can ask for a reset code for any address.
- **Retention.** The records and audit trail are kept until the organisation is deleted. Logs are kept for 30
  days by default.
- **Encryption.** AWS-managed encryption at rest. The bucket is private and versioned.
