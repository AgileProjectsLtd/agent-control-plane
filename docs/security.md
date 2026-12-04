# Security

Threats ACP is designed to mitigate, how it handles data, and how to report a vulnerability. This is not a
certification and implies no compliance with any standard.

ACP is a register. It holds what people declare about their AI tools and is **not connected to those tools**: it does
not prevent, detect or stop anything an AI tool does. See
[coverage](overview.md#coverage-declared-connected-enforced).

## Threat model

| Threat | Mitigation in ACP |
|---|---|
| One organisation reading or changing another's records | See [tenant isolation](#tenant-isolation) |
| Reading or changing records beyond your role | Server-side permission checks on every route, and per use case where a role holds a permission only for use cases its holder owns; forged body fields are ignored |
| Signing in as someone else | Amazon Cognito sign-in with a verified email address and an optional authenticator app (a deployment can require it); the API accepts only Cognito access tokens, checked by API Gateway and again in the application |
| Joining a workspace you were not invited to | An invitation is tied to an email address and can be accepted only by an account whose address the sign-in service has verified as the same; it lapses after 30 days and can be revoked |
| Marking your own homework | With the rules on (the default), the person who asks for an approval cannot sign it, and a benefit cannot be validated or confirmed by the person who entered it. Switching a rule off is itself audited |
| Changing a card under an approver | A card cannot be changed while an approval request is open, and the request records the card's hash and what was approved. A card later changed to a higher risk, or to handle information about people, loses its approval: it cannot go live, or is flagged if already in use, until approved again |
| Losing every administrator | The last administrator of a workspace cannot be removed or lose the role |
| Tampering with cards or settings | Immutable revisions stored by content hash; conditional updates against the expected revision; before and after hashes audited; the API refuses to serve settings that fail their hash |
| Altering the audit trail | Audit writes are append-only (conditional puts); the API's role cannot update or delete them. Only deleting a whole workspace removes its trail |
| Hostile content in a card | Forms send fields, the server validates them against a schema and rejects unknown ones; the stored YAML subset has no anchors, tags or duplicate keys; notes are rendered escaped with no raw HTML; nothing in a card is executed or given to a model |
| Web injection | Escaped rendering, strict CORS (one exact origin), CSV formula neutralisation on export |
| Abuse of open sign-up | Limits on workspaces per person and on use cases, members and invitations per workspace; request, document and page size limits; API throttling; the service sends no email to addresses typed by users |
| Secret leakage | No credentials in cards or settings; request bodies are not logged; no function has permission to read secrets or invoke a model |
| Dependency compromise | Pinned exact versions and a lockfile; licence and secret scans in CI; an SBOM in each release candidate |

Authentication, tenant isolation, role checks and audit are enforced in code and cannot be switched off from a
workspace. Separation-of-duties rules are a workspace's choice, on by default.

**Out of scope.** Anyone with administrative access to the AWS account can read, alter or delete the data of every
workspace; ACP cannot prevent that. ACP does not discover AI nobody has registered, does not check that what an owner
declares is true, and cannot stop a tool whose use case is paused.

## Tenant isolation

One deployment serves many organisations from shared tables and one bucket. Isolation does not rely on each handler
remembering to filter:

- **Storage is narrowed before a handler runs.** A workspace's items and objects live under `WS#<id>#<generation>#`.
  A workspace route handler receives a store and a blob store that add that prefix to every key, index key and
  listing, and strip it from results; it has no reference to the shared store.
- **One place chooses the workspace.** The router asks the tenancy component which workspace the request is for
  (the `x-acp-workspace` header, or the caller's only workspace) and whether the caller is an active member, with a
  strongly consistent read on every request. No handler accepts a workspace id as a parameter.
- **No oracle.** A workspace the caller is not a member of, a suspended one, a deleted one and a malformed id that
  matches nothing all answer the same "not found".
- **Cursors are bound to their scope.** A pagination cursor from another workspace is rejected.
- **Deletion is by prefix.** Deleting a workspace ends access at once (members and invitations are removed) and a
  scheduled job deletes every item and every object version under the prefix.
- **Tests attack it.** The suite includes another member's workspace id in the header, a removed member, suspended
  and deleting workspaces, foreign cursors, two workspaces holding the same use-case id, and a purge of one workspace
  leaving its neighbour intact.

This is logical isolation inside one AWS account, in one region. There is no per-organisation encryption key and no
choice of region yet.

## Data handling

- **What it holds.** Per workspace: the register (names, providers, owners' names and email addresses, purposes, risk
  levels, labels for kinds of information), approvals and their comments, rule settings, budgets, monthly usage and
  cost figures, benefit claims and their evidence text, members and invitations (email addresses and roles) and the
  audit trail. Accounts (email address and password verifier) are in Amazon Cognito.
- **What it never holds.** Prompts, model output, documents processed by an AI tool, the information a use case
  handles (only labels such as "health"), or credentials for any provider. ACP calls no model and receives no content
  from one.
- **Yours to take and to remove.** An administrator can export everything the workspace holds, and delete the
  workspace. Deletion removes its data from the tables and the bucket; database point-in-time recovery keeps
  recoverable copies for up to 35 days, and logs for their retention period. Deleting a workspace does not delete
  its members' sign-in accounts.
- **No telemetry.** Nothing is sent to the project or any third party.
- **Demo data is fictional.** The demo's organisation, people, figures and benefits are invented and labelled.

| Data | Kept |
|---|---|
| CloudWatch logs | 30 days |
| A workspace's records and audit trail | Until the workspace is deleted |

**Encryption.** AWS-managed encryption at rest. The bucket is private, with public access blocked and versioning on.

**Not yet verified.** This version has not been deployed on AWS, so none of the above has been checked there: it is
asserted by unit, integration and security tests and by tests on the synthesised templates.

## Reporting a vulnerability

Report suspected vulnerabilities privately, as described in [SECURITY.md](../.github/SECURITY.md); do not open public
issues. Include the affected version or commit, a description, reproduction steps and the impact you observed. Avoid
accessing data that is not yours.
