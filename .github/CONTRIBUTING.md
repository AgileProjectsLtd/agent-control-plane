# Contributing

Agent Control Plane is maintained by Agile Projects Limited (hello@agentcontrolplane.app). The code is public under
the Apache License 2.0 so that anyone can read it, check what it does and run it in their own AWS account
([Install](../docs/install.md)).

## Code changes are not being accepted
**Pull requests from outside the maintainers are not being taken**, and this repository limits pull requests to its
collaborators. You are free to fork the code under the licence.

What helps:
- **Installing it:** you do not need permission or an account with us. Follow [Install](../docs/install.md).
- **Something is wrong or unclear:** open an issue saying what you did, what you expected and what happened. Never
  include secrets, account identifiers or an organisation's own records.
- **An idea:** open an issue describing the problem you have.
- **A security problem:** do not open a public issue; follow [SECURITY.md](SECURITY.md).

There is no contributor agreement and no sign-off.

## For maintainers
The rules for changes are in [AGENTS.md](../AGENTS.md). Source files carry `SPDX-License-Identifier: Apache-2.0`; pin
exact dependency versions.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test
pnpm build && pnpm synth
pnpm test:e2e       # browser tests against the local server
pnpm dev -- --demo  # local server with a made-up organisation
pnpm ac install --admin-email <address> --dry-run   # the install plan, changing nothing (needs an AWS sign-in)
pnpm generate       # after editing packages/contracts/src
node scripts/security/secret-scan.mjs
```

## Names and logo
The licence does not grant use of the project's names or logo. You may refer to the project truthfully ("a fork of
Agent Control Plane"), but forks and hosted services must use a different name and must not use the logo (`brand/`, a
mark of Agile Projects Limited). AWS is a trademark of Amazon.com, Inc. or its affiliates; this project is not
affiliated with or endorsed by AWS.
