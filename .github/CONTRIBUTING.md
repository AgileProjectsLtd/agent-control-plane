# Contributing

Agent Control Plane is maintained by Agile Projects Limited (hello@agentcontrolplane.app). The code is public under
the Apache License 2.0 so that anyone can read it, check what it does and reuse it.

## Code changes are not being accepted
**The project is not taking pull requests from outside the maintainers at present**, and pull requests on this
repository are limited to its collaborators. Please do not prepare a change expecting it to be merged. You are free to
fork the code under the licence.

What helps:
- **Something is wrong or unclear:** open an issue with what you did, what you expected and what happened. Never
  include secrets, account identifiers or an organisation's own records.
- **An idea:** open an issue describing the problem you have, not the code you would write.
- **A security problem:** do not open a public issue; follow [SECURITY.md](SECURITY.md).

There is no contributor agreement and no sign-off requirement: only the maintainers commit here.

## For maintainers
- **ACP records and reports; it never runs an AI tool.** No agent runner, scheduling, workflow interpretation,
  arbitrary code execution, agent hosting or call to a model.
- No fabricated metrics, claims or fixtures presented as live data. Say plainly what has not been verified on AWS.
- Security boundaries ([docs/security.md](../docs/security.md)) and the tests in `tests/` are contracts: changes need
  tests, including negative tests for security controls.
- Never commit secrets, `.env` files, credentials, account identifiers or customer data. CI runs a secret scan.
- A change to the rule above, security boundaries, public APIs, configuration schemas or the licence needs a section
  in [docs/decisions.md](../docs/decisions.md).
- Source files carry `SPDX-License-Identifier: Apache-2.0` where the format allows comments. Pin exact dependency
  versions; shipped dependencies must pass `scripts/security/licence-check.mjs`.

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

Every merge to `main` builds an attested release candidate (`build-candidate`); deployments use only those.

## Names and logo
The Apache-2.0 licence does not grant use of the project's names or logo. You may refer to the project truthfully
("works with Agent Control Plane", "a fork of Agent Control Plane"), but forks and hosted services must use a different
name and must not use the logo (`brand/`, a mark of Agile Projects Limited). AWS and Amazon Bedrock are trademarks of
Amazon.com, Inc. or its affiliates; this project is not affiliated with or endorsed by AWS.
