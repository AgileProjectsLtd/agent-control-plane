# Agent Control Plane CDK app

The stacks an organisation installs in its own AWS account: `<name>-foundation` (tables, bucket, sign-in) →
`<name>-console` (the console on CloudFront) → `<name>-application` (the API and the functions). Most people never run
`cdk` themselves: `./install.sh` does, as described in [Install](../../docs/install.md). What each function may do is
in [Security in detail](../../docs/security.md); the install options are in [Install](../../docs/install.md#options).

```bash
pnpm build:lambdas                     # bundles dist/lambdas/*
pnpm --filter @acp/console build       # optional; a placeholder page is deployed otherwise
pnpm synth                             # offline synthesis (no AWS calls), with a placeholder adminEmail
```

The stack tests (`test/`) assert the security-relevant parts of the templates: permissions, tables, sign-in and
headers. Change them together with `docs/security.md`.
