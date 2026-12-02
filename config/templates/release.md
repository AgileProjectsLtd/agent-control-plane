---
kind: Release
schemaVersion: 1
agentId: invoice-review
version: 1.0.0
artifactDigest: "0000000000000000000000000000000000000000000000000000000000000000"
sourceCommit: abc1234
stage: sandbox
evaluationRefs: [invoice-review-basic]
---
# Release record (template)

A release record captures the **externally built** artifact digest (SHA-256 of the deployment package, lowercase hex),
the source commit, the target stage binding and the evaluation evidence references. It contains no workflow definitions
or executable prompts: Agent Control Plane never builds, deploys or runs agent code.

Releases are created through `POST /api/v1/agents/{id}/versions` (or the console). This Markdown form is for review and
export; the authoritative immutable manifest is stored by the control plane and pinned to the Agent Card revision and
configuration revision at submission.
