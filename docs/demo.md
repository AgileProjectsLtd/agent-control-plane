# Interactive demo

The opt-in interactive demo lets anonymous visitors use the **real** console and API as the people of a made-up
organisation, each visitor in a private, short-lived copy. Nothing in a normal installation enables it.

The organisation is **Riverbend Health**, a regional hospital and aged-care provider with about 2,000 staff. Its
register holds 15 AI use cases of the kinds such an organisation meets: an office assistant, features inside clinical
and rostering systems, things built in-house, a retired pilot, and public tools staff use without approval. They are
at every stage from idea to retired, with approvals signed and waiting, monthly budgets, up to two years of monthly
usage and cost, and benefits claimed and validated.

Everything in it is made up: the organisation, the people, the suppliers other than the two widely known products it
names, the figures and the benefits. Nothing in it describes how any real product performs or what it costs. Monthly
figures are generated from seeded `ScenarioProfile` documents and stored with the source `synthetic-demo`, which the
views label. There is no model, no real inference, no email, no external call and no customer data.

**The demo is a fixed picture, not a simulation.** It is built as of the moment the function starts, shown as "as of"
in the console, and no new figures arrive. A visitor can act as six people (chief executive, finance lead, IT lead,
compliance lead, the owner of a use case, and the workspace administrator) and do what each may do in the product:
register and assess a use case, import a list from a spreadsheet (as the IT lead), ask for and sign an approval,
pause one, switch a rule, change a budget, record a month's figures, validate a benefit. The register, flags, views and audit trail respond. Creating or deleting
workspaces, invitations and changing members are switched off in the demo.

The hosted demo at [agentcontrolplane.app/demo](https://agentcontrolplane.app/demo/) runs this code, deployed from an
attested release candidate. It **has not been load-tested on AWS**, and the cost figures below were counted locally.

The console header shows a persistent "Demo" marker (the full notice is its tooltip and accessible text), who the
visitor is acting as, the date the figures are as of, and "Start fresh", which gives the visitor a new copy.

## Run it locally

```bash
pnpm --filter @acp/console build
pnpm dev -- --interactive-demo
```

The server listens on `http://127.0.0.1:8787/` (`--port` to change). `pnpm dev -- --interactive-demo --base-path /demo`
emulates [path-prefix hosting](#serve-under-a-path-of-an-existing-site). `pnpm dev -- --demo` instead runs the product
as a customer meets it, with Riverbend Health as a ready-made workspace beside sign-up, invitations and a second
workspace; see [`scripts/local/README.md`](../scripts/local/README.md).

## How it works

The demo code is [`packages/demo`](../packages/demo/src) (the same handlers, role checks and services as the product),
the organisation is [`config/demo`](../config/demo) (`ScenarioProfile` documents and the `synthetic-demo` source are
refused everywhere else), and one `services/demo-api` Lambda serves all visitors with that content embedded at build
time. The stack is a separate CDK app (`infra/cdk/bin/demo.ts`, `infra/cdk/lib/demo-stack.ts`) that the product app
never references.

![A visitor's browser reaches CloudFront, which serves the console build from a private S3 bucket and sends /api/* and /demo/* to an HTTP API with no authorizer; one demo-api Lambda serves every visitor and keeps each visitor's workspace in DynamoDB and S3.](images/demo-architecture.svg)

- **Baseline.** Riverbend Health is built once per function instance by calling the product's own services in the
  order the events would have happened (register, assess, request, sign, go live, review), so approvals, flags and
  the audit trail are in the state a real workspace would reach. It is then copied into each new visitor's copy.
- **Isolation.** One shared installation, no per-visitor stacks, roles or processes. Each visitor's copy is a
  workspace inside the visitor's own storage scope: every key, index and pagination cursor carries that scope, so
  every data path is scoped.
- **Sessions.** An opaque high-entropy token in an `HttpOnly; Secure; SameSite=Strict` cookie; only its SHA-256 is
  stored, and the copy and the person are resolved server-side per request. Changes need a CSRF header token and an
  allowed `Origin`. Sessions end after 30 minutes idle or 2 hours in total; DynamoDB TTL and an S3 lifecycle rule
  then delete the data.
- **People.** Visitors switch between six made-up members of the workspace, one for each role; switches are audited.
  The product has no switching of people and no anonymous endpoints: demo routes are not in the product route table.

## Deploy a demo installation

Use a separate AWS account, or at least a stack name separate from any real installation. You need Node.js 22+, pnpm
and a CDK-bootstrapped account and region.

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

`demoAllowedOrigins` is required in practice: without it every browser mutation is refused (fail closed). Optional
context: `domainName` + `certificateArn` (ACM, us-east-1), `demoReservedConcurrency` (default 20),
`demoRateLimit`/`demoBurstLimit` (API stage throttling, defaults 50/100), `demoDisabled=true`, `demoAlarmTopicArn`.
Synthesise without deploying: `pnpm synth:demo`.

The stack is `<name>-demo-app`; resources follow `acp-<installation>-*` with installation `<name>-demo`: tables
`acp-<name>-demo-<table>`, Lambda `acp-<name>-demo-api`, blob bucket `acp-<name>-demo-blobs-<account>-<region>`.

### Serve under a path of an existing site

For example `https://www.example.org/demo/` from an existing CloudFront distribution:

- Deploy with `-c publicBasePath=/demo -c publicOrigin=https://www.example.org` and include that origin in
  `demoAllowedOrigins`. The stack rewrites the console's `<base href="/" />` to `<base href="/demo/" />`, sets the
  console API base (`config.json` `apiUrl`) to `/demo` and scopes the session cookie to `Path=/demo`
  (`ACP_DEMO_COOKIE_PATH`). Without `publicBasePath` nothing changes; the console build itself is path-agnostic.
- On the existing distribution, route `/demo` and `/demo/*` to the stack output `DemoOriginDomainName` (HTTPS only, all
  methods, caching disabled, forward all viewer headers except `Host`, cookies and query strings) with a
  viewer-request function that redirects `/demo` to `/demo/` and strips the `/demo` prefix from every other path.
  Do not attach the site's response-headers policy to these behaviours, so the demo's security headers pass through.

## Operate it

- **Kill switch.** Put `{"pk": "DEMOCONTROL", "sk": "META", "disabled": true}` into the `acp-<name>-demo-registry`
  table (effective within 30 seconds) or redeploy with `-c demoDisabled=true`. New sessions and every request except
  reading the current session then return 503; the static site stays up.
- **Limits** (defaults, configurable via `ACP_DEMO_LIMITS`): 50 active workspaces, 100 new sessions per hour and 120
  requests per minute per workspace. Protection is per-workspace and global; add per-IP limits or AWS WAF in
  front of CloudFront if needed. A visitor refused a new session is told the demo is at capacity. A visitor whose own
  workspace has used its minute's requests is told "Too many requests in the last minute", and the console retries by
  itself.
- **Alarms.** Lambda errors, throttles, p95 duration; API 5xx and 4xx spikes. Visible in CloudWatch, or notify a topic
  you own with `-c demoAlarmTopicArn=<existing SNS topic ARN>`.
- **Teardown.** `cdk destroy --app "npx tsx bin/demo.ts" -c installationName=<name>`. Tables go with the stack; the
  blob bucket must be empty (objects expire after one day).

## Cost drivers

Counted locally with `npx tsx services/demo-api/scripts/measure-ops.ts` (in-memory store, **not** AWS); measure before
relying on these.

| Operation | Storage operations |
|---|---|
| New visitor (a copy of the baseline) | ~460 (450 items and 21 objects written) |
| Register list | ~10 reads |
| Chief executive's view | ~12 reads |

DynamoDB on-demand requests dominate, then Lambda duration, API Gateway requests and CloudFront transfer. There are no
idle processes and no model charges. Use current regional prices; this page quotes none.
