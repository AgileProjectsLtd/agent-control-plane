# Contributing

Thank you for helping improve Agent Control Plane. The project is maintained by Agile Projects Limited
(hello@agentcontrolplane.app); maintainers review and merge changes, triage reports and approve releases.

## Ground rules
- **ACP controls agents; it never runs agents.** Changes that add an agent runner, agent scheduling, workflow
  interpretation, arbitrary code execution or agent hosting will not be accepted.
- No fabricated metrics, claims or fixtures presented as live data. Unknown values are shown as N/A; examples use
  synthetic data. Say plainly what has not been verified on AWS.
- Security boundaries ([docs/security.md](../docs/security.md)) and the tests in `tests/` are contracts: changes need
  tests, including negative tests for security controls.
- Never commit secrets, `.env` files, credentials, account identifiers or customer data. CI runs a secret scan.
- Changes to the non-negotiable rule above, security boundaries, public APIs, configuration schemas or the licence need
  a section in [docs/decisions.md](../docs/decisions.md) and maintainer agreement.

## Developer Certificate of Origin (DCO)
Every commit must be signed off under the [Developer Certificate of Origin 1.1](https://developercertificate.org/) with
your real name:

```bash
git commit -s -m "Describe the change"
```

This adds `Signed-off-by: Your Name <you@example.com>`, certifying that you wrote the change or otherwise have the right
to submit it under the project licence. Unsigned commits cannot be merged, and nobody adds a sign-off on your behalf.

## Development
```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test
pnpm build && pnpm synth
pnpm test:e2e       # Playwright against the local server
pnpm dev -- --demo  # local server: simulated identities, in-memory store, synthetic data
pnpm generate       # regenerate schemas, types and OpenAPI after editing packages/contracts/src
node scripts/security/secret-scan.mjs
```

## Pull requests
- Keep changes focused, with tests and documentation; fill in the pull request template.
- Source files carry `SPDX-License-Identifier: Apache-2.0` where the format allows comments.
- Pin exact dependency versions and explain any new dependency (purpose, licence, maintenance). Shipped dependencies
  must pass `scripts/security/licence-check.mjs`.
- CI must pass; pull-request CI runs with a read-only token and no cloud credentials. A maintainer other than the author
  approves.

## Security issues
Do not open public issues for vulnerabilities; follow [SECURITY.md](SECURITY.md).

## Names and logo
The Apache-2.0 licence does not grant use of the project's names or logo. You may refer to the project truthfully
("works with Agent Control Plane", "a fork of Agent Control Plane"), but forks and hosted services must use a different
name and must not use the logo (`brand/`, a mark of Agile Projects Limited). AWS and Amazon Bedrock are trademarks of
Amazon.com, Inc. or its affiliates; this project is not affiliated with or endorsed by AWS.

By contributing you agree that your contributions are licensed under the Apache License 2.0.
