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
- **An organisation runs it in its own AWS account.** No hosted service, public sign-up, telemetry or call home.
- **ACP records and reports; it never runs an AI tool.** No agent runner or hosting, scheduling of agent work,
  workflow engine, arbitrary code execution or call to a model.
- Never present made-up figures as real. Say plainly what has not been run on AWS.
- The security boundaries in [docs/security.md](../docs/security.md) are contracts: a change needs tests, including
  tests that the control refuses what it should.
- Never commit secrets, credentials, account identifiers or any organisation's records. CI runs a secret scan.
- A change to the rule above, a security boundary, the API, a schema or the licence needs a section in
  [docs/decisions.md](../docs/decisions.md).
- Source files carry `SPDX-License-Identifier: Apache-2.0`. Pin exact dependency versions; shipped dependencies must
  pass `scripts/security/licence-check.mjs`.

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

Every merge to `main` builds an attested release candidate (`build-candidate`); the public demo is deployed only from
those.

## Names and logo
The licence does not grant use of the project's names or logo. You may refer to the project truthfully ("a fork of
Agent Control Plane"), but forks and hosted services must use a different name and must not use the logo (`brand/`, a
mark of Agile Projects Limited). AWS is a trademark of Amazon.com, Inc. or its affiliates; this project is not
affiliated with or endorsed by AWS.
