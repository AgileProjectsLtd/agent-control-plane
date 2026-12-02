# Compatibility and tested configurations

This page lists only what has actually been exercised. "Not tested" means exactly that.

| Item | Supported / targeted | Tested | Evidence |
|---|---|---|---|
| Node.js (build, CLI, local demo) | `>=22.13` | 22.23 (Linux) | local and CI test runs |
| Lambda runtime | `nodejs24.x` (CDK `NODEJS_24_X`) | Not tested on AWS | CDK synthesis only |
| AWS CDK | aws-cdk-lib 2.278.0, CLI 2.1149.0 | Synthesis only | `pnpm synth` |
| AWS regions | `us-east-1` suggested first; any commercial region with the required services and your chosen Bedrock model | **None tested** | — |
| AWS partitions | `aws` (others parsed but untested) | None | — |
| Deployment mode | Source install via `pnpm ac install` | Not run against AWS | CLI unit tests only |
| Agent runtime integrations | AWS Lambda (reference) | Local harness only | integration tests with simulated IAM |
| | ECS, AgentCore | Recipes only, unverified | — |
| SDK | `@acp/sdk-js` 0.1.0 ↔ API `v1` | In-process API tests | `packages/sdk-js/test` |
| Configuration schema | `schemaVersion: 1` for all document kinds | Yes | config tests |
| API | `/api/v1`, `/agent/v1`, `/deploy/v1` (OpenAPI 3.1 in `packages/contracts/openapi.json`) | Local router tests | integration tests |
| Browsers (console) | Current Chromium, Firefox, Safari | Chromium only | Playwright |
| Upgrade path | — | No release exists yet | — |

Update this table only with recorded evidence.
