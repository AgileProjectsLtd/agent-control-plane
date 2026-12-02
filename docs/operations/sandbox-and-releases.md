# Sandbox and releases

Sandbox and production are **governance stages** inside one ACP installation. Both run outside ACP under separate
workload roles. Sandbox has its own run namespace, budgets, fixtures and bindings; it cannot use production
credentials, production write tools or real outbound email.

## Release flow

1. **Create a candidate**: `POST /api/v1/agents/{id}/versions` with `version`, `artifactDigest` (hex SHA-256 of
   your deployment package), `sourceCommit` and optional `promptHash`. The current Agent Card revision and its model
   and tool grants are pinned.
2. **Request a test**: `POST …/versions/{v}/test` records the request, points the sandbox binding at this version
   and returns a manifest for your external pipeline. **Nothing is executed by ACP.**
3. **Evaluate**: your sandbox pipeline submits results (see [evaluations](../configuration/evaluations.md)). Only an
   accepted evaluation moves the version to `tested`.
4. **Submit**: requires `tested`, both owners present and active, and revalidation against current configuration.
5. **Approve**: an independent reviewer with `releases.approve` approves or rejects the exact manifest (submitter,
   creator and owners are excluded when `requireIndependentReleaseApprover` is true). Bind the production workload
   role **before** approval: the approved manifest includes the target role.
6. **Deploy externally**: your production pipeline fetches the manifest, verifies the digest, deploys and publishes
   a Lambda version.
7. **Evidence**: the pipeline submits function ARN, version and `CodeSha256`; ACP calls `GetFunction` itself and
   checks the code hash against the approved digest and the execution role against the production binding.
8. **Activate**: requires approved state and verified evidence. The previous active release becomes `superseded`.
   The production binding moves to the new release first, so requests under the old release fail.

## Rollback

`POST …/versions/{v}/rollback` on a `superseded` version re-validates it against **current** policy, catalogue and
grants, and records an independent rollback authorisation. Your pipeline must redeploy that digest and submit fresh
evidence before activation. ACP never redeploys code itself.

## Draft isolation

Card edits create new card revisions; releases pin the revision they were created from, so draft changes do not
affect the active production release.
