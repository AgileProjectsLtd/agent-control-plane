# GitHub Actions integration (OIDC, no long-lived keys)

Reusable workflows for an **agent team's** repository. They are templates: this repository does not run them. Copy
them into your agent's repository; the release flow they implement is described in
[Integrating agents](../../docs/agents.md#github-actions).

| File | Purpose |
|---|---|
| `workflows/acp-sandbox-evaluation.yml` | Build → verify digest against ACP sandbox manifest → deploy sandbox stack → run your evaluations → submit evidence |
| `workflows/acp-production-deploy.yml` | Protected environment → build from release tag → refuse unless the artifact matches the **approved** ACP manifest → deploy → submit deployment evidence |
| `scripts/acp-deploy.ts` | `verify` / `evaluations` / `evidence` commands using `AgentControlPlaneDeployClient` from `@acp/sdk-js` (SigV4) |
| `cdk/oidc-deploy-roles.ts` | Deployer roles trusted only for `repo:<owner>/<repo>:environment:<env>` with scoped `iam:PassRole` to the exact ACP workload role |

## Controls

- **No long-lived AWS keys**: `aws-actions/configure-aws-credentials` with `id-token: write` and role trust conditioned
  on repository, environment and ref.
- **Pin actions by commit SHA**: replace every `<PIN_SHA>` after reviewing the action release.
- **Protected production environment**: required reviewers in GitHub *in addition to* ACP's independent release approval.
- **Digest verification**: the pipeline refuses to deploy unless `sha256(artifact)` equals the approved manifest's
  `artifactDigest`; ACP then independently verifies the deployed Lambda version's `CodeSha256` and execution role.
- **Separation**: deployer roles can call only `/deploy/v1/agents/<agent>/…`; they cannot call `/agent/v1` (models,
  tools) or the human API, so a pipeline cannot approve its own release.
- **Activation is a human action in ACP** after evidence is verified.

## Race conditions and limits

- Two pipelines deploying the same agent: use the workflow `concurrency` group (as shown) and ACP's version state
  machine (only one `approved` → `active` transition succeeds).
- Deploying first and asking for approval later is not possible: the manifest endpoint returns 409 until approval.
- The CDK bootstrap execution role can pass any role unless you bootstrap with a restricted execution policy —
  see the note in `cdk/oidc-deploy-roles.ts`. This is a customer-account governance control ACP cannot enforce.
- Not verified against live AWS/GitHub in this repository.
