# Contributing

Thank you for helping improve Agent Control Plane.

## Ground rules
- **ACP controls agents; it never runs agents.** Contributions that add an agent runner, agent scheduling, workflow
  interpretation, arbitrary code execution or agent hosting will not be accepted (see `docs/adr/0001-no-agent-runner.md`).
- No fabricated metrics, claims or fixtures presented as live data. Unknown values are shown as N/A. Examples use synthetic data.
- Security boundaries (`docs/security/`) and the acceptance tests (`tests/`) are contracts: changes need tests, including
  negative tests for security controls.
- Never commit secrets, `.env` files, credentials, account identifiers or customer data. CI runs a secret scan.

## Developer Certificate of Origin (DCO)
All contributions must be signed off under the [Developer Certificate of Origin 1.1](https://developercertificate.org/).
Sign off each commit with your real name:

```bash
git commit -s -m "Describe the change"
```

This adds `Signed-off-by: Your Name <you@example.com>` certifying that you wrote the change or otherwise have the right to
submit it under the project licence. Pull requests with unsigned commits cannot be merged. Maintainers never add sign-offs
on a contributor's behalf.

## Development
```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test
pnpm build && pnpm synth
pnpm test:e2e       # Playwright against the local demo server
pnpm dev -- --demo  # local demo server (simulated identities, in-memory store, synthetic data)
pnpm generate       # regenerate schemas/types/OpenAPI after editing packages/contracts/src
node scripts/security/secret-scan.mjs
```
Record decisions as ADRs in `docs/adr/`. Update `IMPLEMENTATION_STATUS.md` honestly: anything not executed against AWS is
`NOT_RUN`.

## Pull requests
- Keep changes focused; include tests and documentation. Fill in the pull request template.
- Source files carry `SPDX-License-Identifier: Apache-2.0` where the format allows comments.
- Pin exact dependency versions; explain any new dependency (purpose, licence, maintenance) in the PR. Shipped
  dependencies must pass `scripts/security/licence-check.mjs`.
- CI must pass. CI for pull requests runs with a read-only token and no cloud credentials.
- A maintainer other than the author must approve (see `GOVERNANCE.md`).

## Reporting security issues
Do not open public issues for vulnerabilities; follow [`SECURITY.md`](SECURITY.md).

By contributing you agree that your contributions are licensed under the Apache License 2.0.
