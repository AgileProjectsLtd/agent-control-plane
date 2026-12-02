# ADR 0011 — Synthetic demo provider and simulated adapters

**Status:** Accepted

## Decision
- The model catalogue may contain `provider: synthetic-demo` entries. They are usable only while `deployment.md` has
  `inferenceMode: demo`. The synthetic provider never calls a model, reports zero cost and every response and usage event
  is labelled synthetic; dashboards note when synthetic calls are included.
- Local/test adapters (simulated IAM controller, deployment verifier, directory, recording email sender, collecting
  queue) all report `simulated: true`. Coverage is never `managed` when IAM evidence came from the simulated controller,
  and a simulated deployment verifier only verifies when the installation is explicitly local.
- The local dev server (`pnpm dev`) is labelled "local demo" everywhere and simulates identities via headers. It is never
  packaged into the AWS deployment.
