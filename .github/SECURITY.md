# Security policy

## Reporting a vulnerability
Please **do not** open a public issue, discussion or pull request for a security problem.

- Use GitHub private vulnerability reporting for this repository ("Security" tab → "Report a vulnerability"), or
- email **security@agentcontrolplane.app**.

Include the affected version or commit, reproduction steps and impact. We aim to acknowledge reports within five business
days and to agree a disclosure timeline with you. Vulnerability details stay private until a fix is available; regression
tests are then added to this repository. There is no bug bounty.

## Scope and limitations
Agent Control Plane is a register of the AI an organisation uses. Its limits are documented in
[docs/security.md](../docs/security.md) and [docs/overview.md](../docs/overview.md#coverage-declared-connected-enforced),
including:
- It is not connected to any AI tool or provider: it does not prevent, detect or stop anything a tool does.
- Suspending or retiring an entry records a decision; it does not switch the tool off.
- A budget is a threshold on recorded spend, not a spending cap.
- It cannot constrain administrators of the AWS account it runs in, and does not discover unregistered tools.
- No compliance certification is claimed or implied.

## Supported versions
Pre-release (0.x). No release has been published yet. Once releases exist, security fixes are applied to the latest
release; defective releases are marked and superseded, never overwritten.
