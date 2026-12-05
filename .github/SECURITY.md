# Security policy

## Reporting a vulnerability
Please **do not** open a public issue, discussion or pull request for a security problem.

- Use GitHub private vulnerability reporting for this repository ("Security" tab → "Report a vulnerability"), or
- email **security@agentcontrolplane.app**.

Include the affected commit, the steps to reproduce it and the impact. Please do not access data that is not yours.
We aim to acknowledge reports within five business days and to agree a disclosure date with you. Details stay private
until a fix is available. There is no bug bounty.

## Scope and limits
Agent Control Plane is a register of the AI an organisation uses, installed in the organisation's own AWS account.
The maintainers host only the public demo, which holds made-up data. Its limits are in
[docs/security.md](../docs/security.md) and [docs/overview.md](../docs/overview.md#coverage-declared-connected-enforced):
- It is connected to one thing: AI agents (Amazon Bedrock agents and AgentCore runtimes) in the AWS account it is
  installed in, which it can find and make refuse new requests. It does not prevent, detect or stop anything else.
- Pausing or retiring any other entry records a decision; it does not switch the tool off.
- A budget is a line on a report, not a spending cap.
- It cannot constrain administrators of the AWS account it runs in, who can read and change everything in it, and it
  does not find tools nobody has listed.
- No compliance certification is claimed, and there has been no independent security review.

## Supported versions
Pre-release (0.x), with no published releases. Fixes are made on `main`; an installation gets them by
[upgrading](../docs/install.md#upgrading).
