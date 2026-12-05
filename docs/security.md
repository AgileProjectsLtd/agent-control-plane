# Security

What ACP protects against, how it keeps organisations apart, what data it holds, and how to report a vulnerability.
This is not a certification, and there has been no independent security review.

ACP is a register. It holds what people enter about their AI tools and is **not connected to those tools**: it does
not prevent, detect or stop anything an AI tool does (see
[coverage](overview.md#coverage-declared-connected-enforced)).

## Threat model

| Threat | What ACP does |
|---|---|
| One organisation reading or changing another's records | See [tenant isolation](#tenant-isolation) |
| Doing more than your role allows | The server checks permission on every request |
| Signing in as someone else | Amazon Cognito sign-in with a verified email address, and an authenticator app as an option. The API accepts only Cognito access tokens, checked by API Gateway and again by the application |
| Joining a workspace uninvited | Only an account with the invited, verified email address can accept. An invitation lapses after 30 days and can be revoked |
| Approving your own work | By default, the person who asks for an approval cannot sign it, and the person who enters a benefit cannot validate it. Switching either rule off is audited |
| Changing a card under an approver | A card cannot be changed while an approval is open. A later change to a higher risk, or to handle information about people, loses the approval |
| Losing every administrator | The last administrator cannot be removed |
| Tampering with cards or settings | Each version is stored under a hash of its content and never overwritten; hashes before and after a change are audited |
| Altering the audit trail | Events can only be added. Only deleting a whole workspace removes its trail |
| Hostile content in a card | Every field is checked against a schema. Notes are shown as plain text. Nothing in a card is run or given to a model |
| Web injection | Escaped output, requests accepted from one exact origin, and spreadsheet formulas neutralised in CSV exports |
| Abuse of open sign-up | Limits on what one person or workspace can create, size limits and API throttling. The service emails nobody at an address typed by a user |
| Leaked secrets | No credentials are stored; request bodies are not logged; no function can read secrets or call a model |
| A compromised dependency | Exact pinned versions, licence and secret scans in CI, and a list of components (SBOM) in each release candidate |

Sign-in, tenant isolation, role checks and audit are fixed in code and cannot be switched off from a workspace.

**Out of scope.** Anyone with administrative access to the AWS account can read, change or delete every workspace's
data. ACP does not find AI nobody has listed, does not check that what an owner enters is true, and cannot stop a tool
whose use case is paused.

## Tenant isolation

One deployment serves many organisations from shared tables and one bucket.

- **Storage is narrowed before any handler runs.** A workspace's records live under its own key prefix. A handler
  receives storage that adds the prefix to everything it reads or writes, and has no access to the shared store.
- **One place chooses the workspace.** The router works out which workspace a request is for and checks that the
  caller is an active member, on every request. No handler takes a workspace id as a parameter.
- **No hints.** A workspace you do not belong to, a suspended one, a deleted one and one that never existed all
  answer the same "not found".
- **Page cursors are tied to their workspace.** One from another workspace is rejected.
- **Deletion is by prefix.** Deleting a workspace ends access at once, and a daily job deletes everything under the
  prefix.
- **Tests attack it:** another workspace's id in the header, a removed member, suspended and deleted workspaces,
  foreign cursors, and two workspaces with the same use-case id.

This is separation inside one AWS account, in one region. There is no encryption key per organisation and no choice
of region yet.

## Data handling

- **What it holds.** Per workspace: the register (names, providers, owners' names and email addresses, purposes, risk
  levels, labels for kinds of information), approvals and their comments, rule settings, budgets, monthly usage and
  cost figures, benefit claims and their evidence, members and invitations (email addresses and roles), and the audit
  trail. Sign-in accounts (email address and password verifier) are in Amazon Cognito.
- **What it never holds.** Prompts, model output, documents an AI tool has processed, the information a use case
  handles (only a label such as "health"), or credentials for any provider.
- **Yours to take and to remove.** An administrator can export everything the workspace holds, and delete the
  workspace. Database recovery copies remain for up to 35 days, and logs for their retention period. Deleting a
  workspace does not delete its members' sign-in accounts.
- **No telemetry.** Nothing is sent to the project or any third party.
- **Retention.** A workspace's records and audit trail are kept until the workspace is deleted. Logs are kept for 30
  days by default.
- **Encryption.** AWS-managed encryption at rest. The bucket is private and versioned.

**What has been checked on AWS.** The [demo](demo.md) runs the services and the storage code on AWS. Sign-up, sign-in,
membership checks with real accounts, the operator actions and the daily clean-up have not been run there: they are
covered by unit, integration and security tests and by tests on the generated templates.

## Reporting a vulnerability

Report suspected vulnerabilities privately, as described in [SECURITY.md](../.github/SECURITY.md). Do not open a
public issue.
