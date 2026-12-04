# Security

Threats ACP is designed to mitigate, how it handles data, and how to report a vulnerability. This is not a
certification and implies no compliance with any standard.

ACP is a register. It holds what people declare about their AI tools and is **not connected to those tools**: it does
not prevent, detect or stop anything an AI tool does. See
[coverage](overview.md#coverage-declared-connected-enforced).

## Threat model

| Threat | Mitigation in ACP |
|---|---|
| Reading or changing records outside your remit | Server-side role checks with business-unit and ownership scopes on every object; out-of-scope objects return 404; forged body fields are ignored |
| Signing in as someone else | Amazon Cognito sign-in; the API accepts only Cognito access tokens, checked by API Gateway; no self-registration, users are invited by an administrator |
| Marking your own homework | A benefit cannot be validated or confirmed as realised by the person who entered it; a setting can be made to need an activator other than its author |
| Losing every administrator | The last administrator cannot be removed, and the administrators' recovery permissions cannot be taken away by editing roles |
| Tampering with settings | Immutable revisions stored by content hash; conditional activation against the expected revision; before and after hashes audited; the API refuses to serve if an active document fails its hash |
| Altering the audit trail | Audit writes are append-only (conditional puts); nothing in the application deletes or edits them |
| Hostile content in a document | The YAML parser accepts a safe subset only (no anchors, tags or duplicate keys), unknown fields are rejected, bodies are rendered escaped with no raw HTML, and nothing in a document is executed or given to a model |
| Web injection | Escaped rendering, strict CORS (one exact origin), CSV formula neutralisation on export |
| Secret leakage | No credentials in Markdown; request bodies are not logged; no function has permission to read secrets or invoke a model |
| Denial of service | Request, document and page size limits; API throttling |
| Dependency compromise | Pinned exact versions and a lockfile; licence and secret scans in CI; an SBOM in each release candidate |

Authentication, scoping, audit and the separation-of-duties checks are enforced in code and cannot be removed by
editing a document.

**Out of scope.** Anyone with administrative access to the AWS account can alter or delete the data; ACP cannot
prevent that. ACP does not discover AI tools that nobody has registered, does not check that what an owner declares
is true, and cannot stop a tool whose entry is suspended.

## Data handling

- **What it holds.** The register (names, owners, purposes, risk levels), settings, benefit claims and their
  evidence text, daily activity summaries (counts, tokens and cost per entry and day), and the audit trail. User
  accounts (email addresses and group membership) are in Amazon Cognito.
- **What it never holds.** Prompts, model output, documents processed by an AI tool, or credentials for any provider.
  ACP calls no model and receives no content from one.
- **No telemetry.** Nothing is sent to the project or any third party.
- **Demo data is fictional.** The demo's company, people, figures and benefits are invented.

Retention defaults (set in `deployment.md`; see
[configuration](configuration.md#organisation-and-deployment-settings)):

| Data | Default |
|---|---|
| CloudWatch logs | 30 days |
| Register, settings history, benefits, daily activity summaries, audit trail | Kept |

`retention.runSummaryDays` and `retention.auditDays` are recorded in the settings, but nothing deletes those records
in this version.

**Encryption.** AWS-managed encryption at rest. The configuration bucket is private, with public access blocked and
versioning on.

**Not yet verified.** This version has not been deployed on AWS, so none of the above has been checked there: it is
asserted by unit, integration and security tests and by tests on the synthesised templates.

## Reporting a vulnerability

Report suspected vulnerabilities privately, as described in [SECURITY.md](../.github/SECURITY.md); do not open public
issues. Include the affected version or commit, a description, reproduction steps and the impact you observed. Avoid
accessing data that is not yours.
