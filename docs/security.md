# Security

Who you are trusting, what ACP protects against, how the register is protected, what data it holds, and how to
report a vulnerability. This is not a certification, and there has been no independent security review.

ACP is a register. It holds what people enter about their AI tools and is **not connected to those tools**: it does
not prevent, detect or stop anything an AI tool does (see
[coverage](overview.md#coverage-declared-connected-enforced)).

## Who you are trusting

ACP runs in **your own AWS account**. There is no hosted service and no third-party host: the maintainers have no
access to your installation, receive nothing from it and cannot reach it.

- **Your AWS administrators** can read, change and delete everything in it, as with anything in your account. They
  can also give someone an administrator account in the register (`pnpm ac admin`); that is recorded in the audit
  trail.
- **AWS** runs the services it is built on.
- **The code** is what you cloned. The installer fetches its dependencies from the public npm registry at exact,
  pinned versions.

## Threat model

| Threat | What ACP does |
|---|---|
| A stranger getting in | Nobody can create their own account. Accounts are made only for the administrator named at install and for people an administrator invites. See [how the register is protected](#tenant-isolation) |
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
| Abuse of the sign-in page | There is no way to register. Only an administrator can cause an email, and only to an address they invite. Size limits and API throttling apply; there is no web application firewall in front |
| Leaked secrets | No credentials are stored; request bodies are not logged; no function can read secrets or call a model |
| A compromised dependency | Exact pinned versions, licence and secret scans in CI, and a list of components (SBOM) in each release candidate |

Sign-in, membership checks, role checks and audit are fixed in code and cannot be switched off from the console.

**Out of scope.** Anyone with administrative access to your AWS account can read, change or delete the register's
data, including its audit trail. ACP does not find AI nobody has listed, does not check that what an owner enters is
true, and cannot stop a tool whose use case is paused.

## Tenant isolation

How the one organisation's records are protected inside an installation. An installation holds a single
organisation, in one workspace. The code that keeps workspaces apart is still there and still tested, because the
[demo](demo.md) holds many at once; in your installation it means that only members of your organisation reach its
records.

- **No public sign-up.** The sign-in service will not register anyone. An account exists only for the administrator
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
- **What it holds.** The register (names, providers, owners' names and email addresses, purposes, risk
  levels, labels for kinds of information), approvals and their comments, rule settings, budgets, monthly usage and
  cost figures, benefit claims and their evidence, members and invitations (email addresses and roles), and the audit
  trail. Sign-in accounts (email address and password verifier) are in Amazon Cognito.
- **What it never holds.** Prompts, model output, documents an AI tool has processed, the information a use case
  handles (only a label such as "health"), or credentials for any provider.
- **Yours to take and to remove.** An administrator can export everything the register holds, and delete the
  organisation. Database recovery copies remain for up to 35 days, and logs for their retention period. Deleting the
  organisation does not delete its members' sign-in accounts; [uninstalling with `--delete-data`](install.md#uninstalling)
  removes everything.
- **No telemetry.** Nothing is sent to the maintainers or any third party.
- **Email.** Amazon Cognito emails an invited person a temporary password, and a code to someone resetting a
  password. Nothing else is emailed.
- **Retention.** The records and audit trail are kept until the organisation is deleted. Logs are kept for 30
  days by default.
- **Encryption.** AWS-managed encryption at rest. The bucket is private and versioned.

**What has been checked on AWS.** The [demo](demo.md) runs the services and the storage code on AWS. Installing,
sign-in, accounts made by invitation and their email, membership checks with real accounts, the AWS administrator's
actions and the daily clean-up have not been run there: they are covered by unit, integration and security tests and
by tests on the generated templates.

## Reporting a vulnerability

Report suspected vulnerabilities privately, as described in [SECURITY.md](../.github/SECURITY.md). Do not open a
public issue.
