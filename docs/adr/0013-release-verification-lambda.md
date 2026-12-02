# ADR 0013 — Release verification via Lambda version code hash and exclusive production binding

**Status:** Accepted (live verification NOT_RUN)

## Decision
- A release candidate records the SHA-256 (hex) of the deployment package. Lambda reports `CodeSha256` as base64
  SHA-256 of the same zip, so ACP compares `base64(hex digest)` with both the pipeline-reported and the independently
  observed (`GetFunction` with a numeric version qualifier) values, and checks the execution role equals the bound
  production workload role.
- The production manifest (digest, card hash, config revision, model/tool bindings, target role) is hashed at approval;
  a deployer fetching a manifest whose hash no longer matches must obtain re-approval.
- Activation requires approved state + verified evidence + revalidation against current configuration. Activation first
  moves the production binding's eligible release, then supersedes the previous release.
- Runtime requests cannot attest which version is running. V1 relies on an **exclusive** production binding (one
  workload role per agent stage) and deployment controls; coverage output states that version enforcement relies on the
  exclusive binding and that self-reported versions are not attestation.
- Rollback re-approves a superseded digest after revalidation and clears old deployment evidence, so the external
  pipeline must redeploy and submit fresh evidence.
