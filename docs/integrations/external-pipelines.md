# External pipelines (any CI/CD)

ACP does not build, deploy, test or roll back your code. Any pipeline that can sign AWS requests can participate.

| Step | Who | API |
|---|---|---|
| Build immutable artifact, compute SHA-256 | Your pipeline | — |
| Register candidate version | Human or owner automation | `POST /api/v1/agents/{id}/versions` |
| Record a test request and get the sandbox manifest | Agent owner | `POST /api/v1/agents/{id}/versions/{v}/test` |
| Deploy to sandbox, run evaluations | Your pipeline (sandbox deployer) | `POST /deploy/v1/agents/{id}/releases/{v}/evaluations` |
| Submit for review | Agent owner | `POST /api/v1/agents/{id}/versions/{v}/submit` |
| Independent review | CTO or delegated approver | `POST /api/v1/agents/{id}/versions/{v}/approve` |
| Retrieve approved manifest; verify digest | Your pipeline (production deployer) | `GET /deploy/v1/agents/{id}/releases/{v}/manifest` |
| Deploy, publish version | Your pipeline | — |
| Submit deployment evidence | Your pipeline (production deployer) | `POST /deploy/v1/agents/{id}/releases/{v}/evidence` |
| Activate | Human with `releases.activate` | `POST /api/v1/agents/{id}/versions/{v}/activate` |

Race conditions to handle in your pipeline: re-fetch the manifest immediately before deploying; abort if the approval
was withdrawn or the manifest hash changed; never deploy an artifact whose digest differs from the manifest.
