# Security policy

## Reporting a vulnerability
Please **do not** open a public issue, discussion or pull request for a security problem.

- Use GitHub private vulnerability reporting for this repository ("Security" tab → "Report a vulnerability"), or
- email **security@agentcontrolplane.app**.

Include the affected commit, the steps to reproduce it and the impact. Please do not access data that is not yours.
We aim to acknowledge reports within five business days and to agree a disclosure date with you. Details stay private
until a fix is available. There is no bug bounty.

## Scope and limits
Agent Control Plane runs in the organisation's own AWS account; the maintainers host only the public demo, which holds
made-up data. What it does and does not control is in [docs/security.md](../docs/security.md) and
[docs/overview.md](../docs/overview.md#coverage-declared-connected-enforced).

## Supported versions
Fixes are made on `main`; an installation gets them by
[upgrading](../docs/install.md#upgrading).
