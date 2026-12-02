# Quickstart

## Try it locally (no AWS account)

The repository includes an in-memory local mode for evaluation and development. It uses **simulated** AWS
adapters (IAM, Lambda verification, identity) and the synthetic demo model; nothing it shows is evidence of AWS
enforcement, and the console labels it as local/demo.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm test            # unit and integration tests
pnpm dev             # local demo server (simulated identities)
```

## Install in AWS

See [install from source](../deployment/install-from-source.md) (not yet verified on AWS). Then, in the console:

1. **Confirm the organisation** (`organisation.md`): name, timezone, business units.
2. **Review the baseline policy** (`policy.enterprise-baseline`).
3. **Configure a model**: set a verified model ID and pricing in `models.md`, activate, run preflight.
4. **Choose inference mode** in `deployment.md`: stay in `demo` (synthetic model only) or switch to `live` after
   confirming budgets.
5. **Run the sandbox example**: deploy `examples/standalone-lambda-agent` as its own stack.
6. **Invite users** and assign groups.
7. **Register your first agent** from an Agent Card.

## First governed release (summary)

Register agent → apply sandbox and production roles → bind deployer roles → create version with artifact digest →
request test → pipeline submits evaluation → submit → independent approval → pipeline deploys and submits evidence →
activate. Details: [sandbox and releases](sandbox-and-releases.md).
