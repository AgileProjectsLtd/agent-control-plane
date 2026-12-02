# Interactive demo (opt-in)

> **Status:** implemented and tested locally (in-memory store); **not yet deployed to AWS**. Nothing in a normal
> customer installation enables it.

The interactive demo lets anonymous visitors use the **real** Agent Control Plane console and API against a fictional
company with 16 simulated agents. Each visitor gets a private, short-lived workspace. Simulated agents are synthetic
event producers that send the same controlled requests a real external workload would; current policy, suspension,
budgets and approvals decide every action. There is no real inference, email, IAM change, external call or customer
data.

ACP still never runs agents: the scenario driver executes no code, prompts or workflows. It is a bounded, server-timed
generator of synthetic gateway requests ([ADR 0016](../adr/0016-interactive-demo-mode.md),
[`packages/demo`](../../packages/demo/src)).

## Architecture

| Component | Where | Notes |
|---|---|---|
| Demo mode, workspace scoping, sessions, scenario driver | `packages/demo` | Same handlers, RBAC, policy engine and services as the product |
| Fictional enterprise (16 agents, profiles, organisation config) | `config/demo` | Validated Markdown/YAML; `ScenarioProfile` documents are rejected outside demo installations |
| Demo Lambda | `services/demo-api` | One function for all visitors; content embedded at build time |
| Demo stack (opt-in) | `infra/cdk/bin/demo.ts`, `infra/cdk/lib/demo-stack.ts` | Separate CDK app; the customer app never references it |

```mermaid
flowchart LR
  V[Visitor browser] --> CF[CloudFront]
  CF -->|/ static| S3[(Console bucket)]
  CF -->|/api/* /demo/*, no cache, cookies forwarded| API[HTTP API, no authorizer]
  API --> L[demo-api Lambda]
  L --> D[(DynamoDB: workspace-scoped items, TTL)]
  L --> B[(S3: workspace config blobs, 1-day expiry)]
```

- **One shared installation.** No per-visitor stacks, roles or processes. Isolation is logical: every key, index and
  pagination cursor is prefixed with the visitor's workspace scope inside the storage layer, so every product data path
  is scoped without per-service code.
- **Sessions.** An opaque high-entropy token in an `HttpOnly; Secure; SameSite=Strict` cookie; only its SHA-256 is
  stored. Workspace and role are resolved server-side on every request. Mutations need a CSRF header token and an
  allowed `Origin`. Inactivity expiry 30 minutes, absolute lifetime 2 hours, enforced on every request; DynamoDB TTL and
  an S3 lifecycle rule delete the data afterwards.
- **Roles.** Visitors switch between four fixed fictional users (CEO, CFO, CTO, Compliance) inside the same workspace;
  switches are audited. No visitor can become an administrator. Production installations have no role switching and no
  anonymous endpoints (the demo routes are not in the product route table).
- **Simulation.** The browser requests a tick every few seconds while visible and playing. The server decides elapsed
  simulated time from its own clock (capped, no background catch-up) and processes at most 50 events per tick; a
  per-workspace lease and deterministic idempotency keys stop parallel tabs or retries from duplicating anything.

## Deploying your own demo installation

Use a separate AWS account or at least a separate stack name from any real installation. Requires the same prerequisites
as the source install (Node.js 22+, pnpm, CDK bootstrap).

```bash
pnpm install --frozen-lockfile
pnpm build:lambdas                       # builds dist/lambdas/demo-api with config/demo embedded
pnpm --filter @acp/console build
pnpm --filter @acp/infra-cdk exec cdk deploy --app "npx tsx bin/demo.ts" \
  -c installationName=acp \
  -c sourceCommit=$(git rev-parse HEAD) \
  -c demoAllowedOrigins=https://demo.example.org \
  --region us-east-1 --profile my-aws-profile
```

Optional context: `domainName` + `certificateArn` (ACM, us-east-1), `demoReservedConcurrency` (default 20),
`demoRateLimit`/`demoBurstLimit` (API stage throttling, defaults 50/100), `demoDisabled=true`, `demoAlarmTopicArn` (existing SNS topic for alarm notifications).
`demoAllowedOrigins` is required in practice: with no allowed origins every browser mutation is refused (fail closed).

### Serving the demo under a path of an existing site

To serve the demo at, for example, `https://www.example.org/demo/` from an existing CloudFront distribution:

- Deploy the demo stack with `-c publicBasePath=/demo -c publicOrigin=https://www.example.org` and include that origin in
  `demoAllowedOrigins`. The stack then rewrites the console's `<base href="/" />` to `<base href="/demo/" />`, sets the
  console API base (`config.json` `apiUrl`) to `/demo` and scopes the session cookie to `Path=/demo`
  (`ACP_DEMO_COOKIE_PATH`). Without `publicBasePath` nothing changes.
- On the existing distribution, route `/demo` and `/demo/*` to the stack output `DemoOriginDomainName` (HTTPS only, all
  methods, caching disabled, forward all viewer headers except `Host`, cookies and query strings) and attach a
  viewer-request function that redirects `/demo` to `/demo/` and strips the `/demo` prefix from every other path. Do not
  attach the site's own response-headers policy to these behaviours, so the demo's security headers pass through.
- The console build is path-agnostic (relative asset URLs, router base from `<base href>`). Locally:
  `pnpm dev -- --interactive-demo --base-path /demo` emulates this hosting, and the `interactive-demo-prefix` Playwright
  project tests it. This configuration has not been deployed to AWS by the project yet.

Synthesise without deploying: `pnpm --filter @acp/infra-cdk synth:demo`.

**Physical names.** The stack is `<name>-demo-app`; tables are `acp-<name>-demo-<table>`, the Lambda
`acp-<name>-demo-api` and the blob bucket `acp-<name>-demo-blobs-<account>-<region>`, all following the product's
`acp-<installation>-*` convention with installation `<name>-demo`.

## Operating it

- **Kill switch.** Put `{"pk": "DEMOCONTROL", "sk": "META", "disabled": true}` into the `acp-<name>-demo-registry`
  table (takes effect within 30 seconds), or redeploy with `-c demoDisabled=true`. New sessions and ticks then return
  503 and the static site stays up.
- **Limits** (defaults, configurable via `ACP_DEMO_LIMITS`): 50 active workspaces, 100 new sessions per hour, 6 ticks
  and 120 other requests per minute per workspace, 50 events per tick, 5,000 events per workspace.
- **Alarms.** Lambda errors, throttles, p95 duration; API 5xx and 4xx spikes. Pass `-c demoAlarmTopicArn=<existing SNS topic ARN>` to
  notify a topic you own; otherwise the alarms are visible in CloudWatch only.
- **Teardown.** `cdk destroy --app "npx tsx bin/demo.ts" -c installationName=<name>`. Tables are destroyed with the
  stack; the blob bucket must be empty (objects expire after one day).

## Cost drivers (measure before relying on these)

Measured locally with `npx tsx services/demo-api/scripts/measure-ops.ts` (in-memory store; **not** an AWS measurement):

| Operation | Storage operations |
|---|---|
| New workspace (clone of the baseline) | ~2,550 writes (2,544 items) + 50 S3 objects |
| Tick at 5× (10 s of real time) | mean ~160, p95 ~410 |
| Tick at 20× | mean ~560, p95 ~850 |
| CEO dashboard view | ~75 reads |

Main AWS cost drivers: DynamoDB on-demand requests (dominant; transactional writes bill per item, twice), Lambda
duration, API Gateway requests and CloudFront transfer. There are no idle simulator processes and no model charges. Use
current regional prices; this page deliberately quotes none.

## Limitations

- Simulated IAM, deployment verification and synthetic providers are labelled as such and are never evidence of real
  AWS enforcement.
- The demo has not been deployed or load-tested on AWS yet.
- Abuse protection is per-workspace and global; per-IP limits or AWS WAF can be added in front of CloudFront if needed.
