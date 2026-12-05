# Interactive demo

The demo lets anyone use the **real** console and API as the people of a made-up organisation. Each visitor gets a
private copy that expires. It is live at [agentcontrolplane.app/demo](https://agentcontrolplane.app/demo/), deployed
from an attested release candidate. Nothing in the product itself enables it.

The demo is the only thing the maintainers host. To use the register for your own organisation,
[install it](install.md) in your own AWS account.

The organisation is **Wattlebrook Veterinary Group**, a made-up group of animal hospitals and clinics. Its register
holds 15 AI use cases at every stage from idea to retired, with approvals signed and waiting, budgets, up to two
years of monthly figures, and benefits claimed and validated.

**Everything in it is made up**: the organisation, the people, the figures and the benefits. Nothing describes how a
real product performs or what it costs. The figures are stored with the source `synthetic-demo`, which the console
labels. There is no model, no email and no outside call.

One entry, the client enquiry assistant, is linked to an agent in a **simulated AWS account**: two made-up agents
kept in the visitor's own copy, one of them not in the register. Pausing that entry shows what a real installation
does with a linked AWS agent. Nothing is read from or switched at AWS, and the "AWS agents" page, the entry and
every message about it say "simulated". Every other entry is "declared".

A visitor can act as six people (Chief executive, Finance lead, IT lead, Compliance lead, a use-case owner and the
administrator) and do what each may do: register and assess a use case, import a spreadsheet, ask for and sign an
approval, pause, switch a rule, change a budget, record a month's figures, validate a benefit. Creating or deleting
workspaces, invitations and changing members are switched off.

The demo is a fixed picture, built as of the moment it starts and shown as "as of" in the console. No new figures
arrive. The header shows a "Demo" marker, who the visitor is acting as, and "Start fresh".

## Run it locally

```bash
pnpm --filter @acp/console build
pnpm dev -- --interactive-demo
```

It listens on `http://127.0.0.1:8787/`. More in the [guide to running it locally](../scripts/local/README.md).

## How it works

![A visitor's browser reaches CloudFront, which serves the console build from a private S3 bucket and sends /api/* and /demo/* to an HTTP API with no authorizer; one demo-api Lambda serves every visitor and keeps each visitor's workspace in DynamoDB and S3.](images/demo-architecture.svg)

The demo is [`packages/demo`](../packages/demo/src) with the content in [`config/demo`](../config/demo), served by
one Lambda (`services/demo-api`). Its stack is a separate CDK app (`infra/cdk/bin/demo.ts`) that the product never
refers to, and its routes are not in the product's route table.

- **Built by the real services.** Wattlebrook Veterinary Group is built by calling the product's own services in the order the
  events would have happened, so approvals, flags and the audit trail are as a real workspace would have them. Each
  new visitor gets a copy.
- **Kept apart.** Each visitor's copy is a workspace in its own storage scope, as in the product.
- **Sessions.** A random token in an `HttpOnly; Secure; SameSite=Strict` cookie; only its hash is stored. Changes
  need a CSRF token and an allowed `Origin`. A session ends after 30 minutes idle or 2 hours in total, and its data
  is then deleted.

## Deploy a demo

Use an AWS account apart from any real installation. You need Node.js 22+, pnpm and a CDK-bootstrapped account.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @acp/infra-cdk exec cdk deploy --app "npx tsx bin/demo.ts" \
  -c installationName=acp \
  -c sourceCommit=$(git rev-parse HEAD) \
  -c demoAllowedOrigins=https://demo.example.org \
  --region us-east-1
```

Without `demoAllowedOrigins` every change from a browser is refused. Other options: `domainName` with
`certificateArn` (ACM, us-east-1), `demoReservedConcurrency` (20), `demoRateLimit` and `demoBurstLimit` (50 and 100),
`demoDisabled=true`, `demoAlarmTopicArn`. `pnpm synth:demo` builds the template without deploying. The stack is named
`<name>-demo-app`.

### Serve under a path of an existing site

To serve it at, say, `https://www.example.org/demo/` from a CloudFront distribution you already have:

- Deploy with `-c publicBasePath=/demo -c publicOrigin=https://www.example.org`, and list that origin in
  `demoAllowedOrigins`. The console, its API address and the session cookie then all use `/demo`.
- On your distribution, send `/demo` and `/demo/*` to the stack output `DemoOriginDomainName`: HTTPS only, all
  methods, no caching, forwarding cookies, query strings and every viewer header except `Host`. Add a viewer-request
  function that redirects `/demo` to `/demo/` and removes the `/demo` prefix from other paths. Do not attach your
  site's response-headers policy, so the demo's own security headers pass through.

## Operate it

- **Switch it off.** Put `{"pk": "DEMOCONTROL", "sk": "META", "disabled": true}` in the `acp-<name>-demo-registry`
  table (takes effect within 30 seconds), or redeploy with `-c demoDisabled=true`. Requests then answer 503; the
  static pages stay up.
- **Limits** (defaults; change with `ACP_DEMO_LIMITS`): 50 visitors at once, 100 new sessions an hour, and 120
  requests a minute for each visitor. There is no limit per IP address: add AWS WAF in front if needed.
- **Alarms.** Lambda errors, throttles and slow responses; API 5xx and 4xx spikes. Send them to a topic you own with
  `demoAlarmTopicArn`.
- **Remove it.** `cdk destroy --app "npx tsx bin/demo.ts" -c installationName=<name>`. The tables go with the stack;
  the data bucket must be empty first (objects expire after one day).

## Cost

Counted locally with `npx tsx services/demo-api/scripts/measure-ops.ts`, **not measured on AWS**. A new visitor costs
about 460 storage operations (450 items and 21 documents copied). Listing the register takes about 10 reads, and the
Chief executive's view about 12. Database requests are the main cost, then Lambda time. Nothing runs when nobody is
visiting, and there are no model charges. The demo has not been load-tested.
