# Security policy

## Reporting a vulnerability
Please **do not** open a public issue, discussion or pull request for a security problem.

- Use GitHub private vulnerability reporting for this repository ("Security" tab → "Report a vulnerability"), or
- email the security contact: **[SECURITY CONTACT — to be confirmed by the project owner]**.

<!-- LAUNCH BLOCKER: replace the placeholder with a monitored security contact and enable private
     vulnerability reporting before publication. -->

Include the affected version or commit, reproduction steps and impact. We aim to acknowledge reports within five business
days and to agree a disclosure timeline with you. Vulnerability details stay private until a fix is available; regression
tests are then added to this repository. There is no bug bounty.

## Scope and limitations
Agent Control Plane is self-hosted in your AWS account. Its guarantees are deliberately limited and documented in
`docs/security/threat-model.md` and `docs/architecture/coverage-and-limits.md`, including:
- It enforces controls only on requests that flow through its gateway and on IAM resources it manages or verifies.
- The default IAM-managed profile does not prevent arbitrary network egress from agent workloads.
- It cannot constrain privileged AWS account administrators or unmanaged workloads.
- Suspension cannot terminate external runtimes or reverse already dispatched actions.
- Budget limits are application-level admission limits, not an AWS bill cap.
- No compliance certification is claimed or implied.

## Supported versions
Pre-release (0.x). No release has been published yet. Once releases exist, security fixes are applied to the latest
release; defective releases are marked and superseded, never overwritten.
