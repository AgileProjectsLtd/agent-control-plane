# GitHub Actions

Use GitHub OIDC for AWS access. Do not store long-lived AWS keys in repository secrets.

> Status: template only; not yet verified on AWS. See `integrations/github-actions`.

## Pattern

- One deployment role per agent stage, trusted only for your repository, branch or tag and GitHub environment
  (`token.actions.githubusercontent.com:sub` = `repo:ORG/REPO:environment:production`).
- Protect the production environment with required reviewers.
- Register each deployment role in ACP as a **deployer** binding:
  `POST /api/v1/agents/{id}/bindings` with `{kind: deployer, stage, roleArn}`.

## Sandbox job

1. Build the artifact and compute its SHA-256.
2. Create the candidate version in ACP (`POST /api/v1/agents/{id}/versions` with `artifactDigest` and
   `sourceCommit`) — this uses a human-authorised API in V1 (for example a maintainer runs it, or an owner's
   automation token).
3. Deploy to the sandbox function with the sandbox role, run your evaluation suite, submit results to
   `/deploy/v1/agents/{id}/releases/{v}/evaluations`.

## Production job

1. Fetch `/deploy/v1/agents/{id}/releases/{v}/manifest` with the production deployer identity. Refuse to continue
   unless the manifest is approved and its `artifactDigest` equals the SHA-256 of the artifact you are deploying.
2. Deploy and publish an immutable Lambda version.
3. Submit `/deploy/v1/agents/{id}/releases/{v}/evidence` with the function ARN, version and Lambda `CodeSha256`.
4. A human with `releases.activate` activates the release once ACP reports the evidence verified.

Deployment identities cannot invoke models or approve their own releases.
