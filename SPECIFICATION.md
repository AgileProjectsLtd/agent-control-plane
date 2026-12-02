<!-- SPDX-License-Identifier: Apache-2.0 -->
# Agent Control Plane — V1 product specification

This is the canonical **product** specification for Agent Control Plane (ACP). It is the V1 technical specification,
revision 1.1 (2 December 2026), reproduced below with the amendments in this preamble. Where the body conflicts with an
amendment, the amendment wins. Implementation status against this specification is tracked in
[`IMPLEMENTATION_STATUS.md`](IMPLEMENTATION_STATUS.md); differences are documented there and in [`docs/adr`](docs/adr),
not silently claimed as compliance.

## Amendments (repository split, December 2026)

1. **Repositories.** The single-monorepo layout in §3 is superseded. This public repository (`agent-control-plane`) is the
   sole canonical product source: console, services, packages, customer infrastructure and installer, configuration
   defaults, integrations, examples, tests and product documentation. The project's own operations — the marketing website,
   official release validation and publication, project-owned AWS environments and runbooks — are maintained by the
   maintainers outside this repository. No build, test, install or runtime of the product depends on them, on project-owned
   services, or on a licence server.
2. **Website.** `apps/website` (§3, §13) is not part of this repository. The project website renders a pinned version of
   `docs/` from this repository. Installation never depends on the website.
3. **Licence.** Apache-2.0 is the selected licence for code, SDKs, configuration, templates, examples and documentation
   (replacing "recommended" in §3). The copyright holder must be confirmed by the project owner before publication.
4. **Releases.** §3 and §16 release operations are replaced by *build once, validate, promote*: this repository builds an
   unpublished release **candidate** from a reviewed commit (`.github/workflows/build-candidate.yml`, `pnpm ac release`)
   with a manifest (`packages/contracts/src/release-manifest.ts`), SBOM and provenance attestation; the maintainers validate
   that exact candidate in an isolated AWS account and only then publish it. Public CI never receives cloud credentials.
   See [`docs/operations/releases.md`](docs/operations/releases.md).
5. **Install paths.** The source install (§4.1) never downloads official release assets. A prebuilt-release route may
   download public immutable assets once releases exist. One-click CloudFormation launch (§4.2) remains unimplemented and
   must not be advertised until verified.
6. **Interactive demo (addendum, P0 for public launch).** An anonymous "Try it out" experience is required (supersedes the
   optional read-only demo of the migration instructions). It runs the real console and domain logic on per-visitor,
   workspace-scoped data with a fictional enterprise and an external synthetic scenario driver, in a dedicated, explicitly
   enabled demo installation. Customer installations never expose demo, anonymous or role-switching endpoints. The website's
   primary calls to action are **Try it out** and **Deploy to AWS** (§13). Design and gap analysis:
   [`docs/adr/0016-interactive-demo-mode.md`](docs/adr/0016-interactive-demo-mode.md).
7. **Role defaults (§6.1).** Compliance may decide pending tool approvals (bound to the `approver` role by default) and the
   CTO maintains the model allowlist (`config.activate.models`). Benefits distinguish claimed, validated and realised;
   revenue uplift is recorded margin-adjusted; working-capital improvements are not P&L cash unless Finance converts them.

---

## Original specification text (revision 1.1)

### Agent Control Plane
### V1 product, architecture and implementation specification

**Product:** Agent Control Plane  
**Public domain:** https://agentcontrolplane.app  
**Proposed repository:** `github.com/<OWNER>/agent-control-plane` (organisation and repository name to be confirmed)  
**Delivery model:** Open source, self-hosted in the customer's AWS account  
**Specification version:** 1.1 · 2 December 2026  
**Audience:** An autonomous coding agent or engineering team implementing the first public release  
**Status:** Build specification, not a claim that the service or repository already exists.

---

## 0. Instructions to the implementation agent

**Non-negotiable architecture: ACP controls agents; it never runs agents.** All agent business logic, prompts, scheduling, orchestration, memory, workflow state, retries and code execution belong to independently deployed workloads. No agent runner, job scheduler for agent work, workflow interpreter, arbitrary code execution or agent hosting is permitted in the core. Gateway Lambdas execute individual authorised model/tool requests only. Approval dispatch and telemetry processing are ACP transactions, not agent workflows. Example agents must deploy to separate application stacks, never as part of ACP installation.

Build a working, deployable V1, not a prototype consisting of mock dashboards. The product consists of (1) a public marketing and documentation website, (2) an open-source application and integration SDK, (3) infrastructure-as-code and release packaging, and (4) a default set of Markdown configuration documents. Build these in a monorepo. Follow the scope, contracts, security boundaries and acceptance tests in this specification. Where a detail is not prescribed, choose the simplest reliable implementation and record the choice in an architecture decision record (ADR).

Use real AWS APIs for the AWS deployment. Local emulators and fake providers are acceptable only for tests and explicitly labelled demo mode. Never represent fixtures as live customer metrics. Do not claim a deployment, security guarantee or successful AWS integration without corresponding evidence. Do not create paid AWS resources, publish to GitHub, modify DNS or accept third-party model terms without the operator's authorisation. The build deliverable must work without any proprietary Agent Control Plane service, licence server or project-operated control plane.

Requirements labelled MUST are release blockers; SHOULD are preferred unless an ADR records a reason; MAY are optional. Implement the V1 scope before extensions. If AWS APIs, dependencies or regional availability differ from this document, verify official documentation and adapt implementation while preserving the security and behavioural contracts. Record actual commands, test results, limitations and remaining blockers in `IMPLEMENTATION_STATUS.md`.

## 1. Product definition

Agent Control Plane is the enterprise management and enforcement layer for AI agents. It provides a registry of agents, named accountability, operational and economic visibility, centrally enforceable policies, external sandbox registration, versioned production release governance, and standard executive dashboards. It complements AWS's AI compute, data, inference, agent platform and agent application layers; it does not replace them.

**Positioning:** Build agents anywhere. Manage centrally. Control what they can do. Improve continuously.

The agent is the primary asset; models are replaceable dependencies. A model card describes a model, whereas an Agent Card describes the business asset, its owners, permitted actions, versions, operating metrics and value. V1 is AWS-first, not an AWS-only data model. Future providers must be pluggable behind interfaces, but V1 must not ship speculative multi-cloud abstractions that add operational overhead.

### 1.1 Users

| Persona | Primary questions | V1 experience |
|---|---|---|
| CEO | What AI is deployed? Is adoption creating value? | Estate, adoption and value dashboard |
| CFO | What does AI cost, who spends it, what benefits are verified? | Cost, budgets, benefits and ROI dashboard |
| CTO | Who owns each agent? Is it healthy? Can we stop or upgrade it? | Registry, health, versions, models, deployment and incident view |
| Compliance | What is each agent allowed to do? Which actions were blocked or approved? | Policy, permissions, coverage, exceptions and audit dashboard |
| Agent owner/developer | Can I test an agent and safely release an improved version? | Agent workspace, sandbox, runs, evaluations and release request |
| Approver | What exact action am I being asked to authorise? | Approval inbox and decision history |
| Administrator | Can I install, configure and maintain this with minimal effort? | Setup, identity, configuration and health |

### 1.2 V1 scope

MUST: public site and documentation; reproducible single-command AWS installation; setup wizard; agent registry and basic Agent Cards; agent identity; Bedrock model gateway; controlled tool gateway; deterministic policies; budgets and token/cost tracking; human approvals; durable run telemetry records; independently deployed example agent; external sandbox and release governance; IAM role provisioning and reconciliation; CI/CD release authorisation; version rollback authorisation and suspension; four executive dashboards; agent owner view; audit trail; Markdown import/export and validation; SDK and integration example; backup, update and uninstall instructions.

SHOULD: CloudFormation console launch experience, packaged release artifacts, finance benefit approval, basic evaluation harness, optional existing Cognito integration, AgentCore integration example and telemetry import.

Not in V1: agent runner, agent hosting, agent execution queues, general-purpose workflow builder, arbitrary uploaded code execution, autonomous model optimisation, automatic discovery of every agent in an AWS account, generic BI, multi-tenant SaaS, full enterprise SSO directory synchronisation, all AWS regions, full MCP protocol gateway, universal interception of third-party SaaS agents, hosted managed service, arbitrary customer SQL, advanced model cards, general-purpose data platform. A feature absent from V1 must not appear as an enabled UI control.

## 2. Architecture decisions

### 2.1 Deployment model

Default to **one installed Agent Control Plane instance per organisation, in one AWS account and region**, with production and sandbox agent lifecycle stages inside that instance. No separate application UAT stack is required to begin. An installation is distinct from an agent's lifecycle stage.

Offer optional separate Agent Control Plane installations for application development/UAT/production, particularly for platform upgrades or regulatory isolation. These have separate data, credentials, keys and endpoints; recommend separate AWS accounts for strong isolation. They are never required for ordinary agent development. A platform upgrade and an agent release are distinct operations.

| Concept | Default | Optional |
|---|---|---|
| Agent Control Plane application environment | One `prod` installation | Independent `dev`, `uat`, `prod` installations |
| Agent development stage | Logical sandbox registration; separate external workload | Separate AWS workload account |
| Agent production stage | Approved external production workload | Separate AWS workload account |
| Data isolation | Distinct stage keys, roles, credentials and fixtures | Separate AWS accounts for stronger isolation |
| Configuration promotion | Explicit review and version activation | Export/import reviewed Markdown across installations |

Sandbox is a governance stage, not a runtime or hostile-code isolation boundary. All sandbox and production code executes externally under separate workload identities, credentials and resource scopes. Default: one ACP installation; no separate ACP UAT needed for agent development. Separate ACP installations are optional for platform changes.

### 2.2 Default technology stack

Use TypeScript throughout; current supported Node.js LTS, pinned to a Lambda-supported runtime at implementation time. Use pnpm workspaces with lockfile, React + Vite for application SPA, Astro or a static Vite build for marketing/docs (choose Astro), AWS CDK v2 in TypeScript for IaC, AWS SDK v3, Zod or JSON Schema/Ajv for validation (choose JSON Schema + Ajv and generate TS types), Vitest for unit/integration tests, Playwright for end-to-end tests. Use OpenAPI 3.1 for HTTP contracts. Prefer simple CSS and accessible components; avoid dependencies requiring SaaS accounts. Pin exact dependencies and runtime versions in the release, not floating `latest`.

Choose serverless rather than ECS/RDS as the default: low idle cost, minimal administration, no database server or mandatory NAT gateway. DynamoDB is sufficient for the bounded registry, run summaries, budgets and audit access patterns. Use precomputed aggregates rather than generic analytics queries. PostgreSQL and always-on compute can be later deployment options if demonstrated necessary.

```mermaid
flowchart TB
  Public[agentcontrolplane.app static marketing and docs] --> Repo[Public GitHub and release assets]
  Repo --> Install[Customer CLI or CloudFormation launch]
  subgraph Customer[AWS customer account and region]
    UI[CloudFront + private S3 console] --> API[API Gateway human API]
    UI --> Auth[Cognito user pool]
    API --> Control[Control API Lambdas]
    GW[API Gateway IAM-authenticated agent API] --> Identity[Resolve registered AWS role]
    Identity --> Policy
    Policy[Deterministic policy and budget checks]
    Policy --> Model[Bedrock model adapter]
    Policy --> Tool[Controlled tool executor]
    Tool --> Approval[Durable approvals and queue]
    Tool --> Systems[Allowlisted enterprise tools]
    Model --> Bedrock[Amazon Bedrock]
    Control --> DB[DynamoDB registry, runs and audit]
    Policy --> DB
    Approval --> DB
    Control --> IAMController[Scoped IAM controller and reconciliation]
    IAMController --> IAM[AWS IAM roles and boundaries]
    Control --> Config[S3 immutable Markdown revisions]
    DB --> Aggregate[Scheduled aggregation worker]
    Aggregate --> DB
    Control --> Logs[CloudWatch operational telemetry]
    GW --> Logs
  end
  subgraph External[Independent agent application stacks]
    Sandbox[Sandbox workload] --> SDK[ACP SDK or SigV4 REST]
    Production[Production workload] --> SDK
    Pipeline[External CI/CD] --> Production
  end
  SDK --> GW
  IAM --> Sandbox
  IAM --> Production
  Pipeline --> API
  Install --> Customer
```

### 2.3 AWS resource inventory

| Service | Default use and provisioning |
|---|---|
| CloudFormation / CDK | Provision and update named stacks; tag all resources |
| S3 | Private UI origin, versioned config, evaluation fixtures and optional audit archive; public access blocked |
| CloudFront | HTTPS console using generated distribution hostname; origin access control; optional customer domain |
| Cognito | Admin-invited users, JWT access tokens, role groups, MFA, hosted login with PKCE |
| API Gateway HTTP API | Human routes using JWT authorizer, machine routes using AWS IAM/SigV4; exact CORS origin |
| Lambda | Separate management, model, tool, run-reporting, approval, IAM controller, telemetry and reporting functions with scoped IAM roles |
| DynamoDB | On-demand tables, PITR for state tables, TTL only for explicitly ephemeral records |
| SQS | Durable approval/tool dispatch and telemetry processing, dead-letter queues |
| EventBridge | Scheduled approval recovery, expiration, aggregate reconciliation, IAM drift checks and stale telemetry detection |
| Bedrock | Model inference through Converse API; existing regional service, not a provisioned model server |
| IAM | Human application roles, installer roles, per-agent/stage workload roles and boundaries, scoped service identities |
| Secrets Manager | Optional external tool credentials only; no credentials in Markdown |
| KMS | AWS-managed encryption defaults; optional customer-managed key where supported |
| CloudWatch | Logs, alarms, metrics; bounded retention and no prompt logging by default |
| SES | Optional real outbound email integration, disabled until verified and explicitly enabled |
| AWS Budgets | Optional account-level alert, not an enforcement mechanism; may require billing permissions |

AgentCore Runtime, Gateway, Identity, Memory and Observability are not mandatory base dependencies. Provide an adapter recipe for customers already using AgentCore. Do not install any orchestration platform or runtime to host agent applications. Bedrock is an AWS service already available where supported: configure IAM, selected model IDs, region, inference profiles and any prerequisites; do not claim to create Bedrock itself.

### 2.4 Trust boundaries

Separate human control plane from machine action plane. Human JWTs must never grant direct model/tool invocation; agent credentials must never grant human admin APIs. Model and tool Lambdas have different roles. Only the model adapter holds Bedrock inference permissions; only the controlled tool executor holds approved external credentials. A registered agent does not automatically acquire permissions. The action plane is the authority for each controlled request; no LLM makes final authorisation decisions.

Managed agents must lack direct Bedrock inference and mediated connector credentials; external workloads must remove alternate credentials and restrict network paths as appropriate. Registration and SDK hooks alone are not enforcement. AWS IAM controls AWS resource access, not arbitrary outbound traffic; restricted networking is an optional stronger profile. Separate workloads, deployment identities and administrator identities. No claim of control over privileged account administrators or unmanaged workloads.

### 2.5 Enforcement profiles and responsibility

| Profile | Guarantees and limitations |
|---|---|
| Registered / observed | Metadata and self-reported telemetry; no hard control claimed |
| IAM managed (default onboarding) | Verified scoped role and boundary, direct inference denied, mediated AWS capabilities enforced; network bypass may remain |
| Restricted network (optional) | IAM managed plus verified private networking, controlled endpoints and egress, restricted secrets and deployment identities; coverage limited to evidenced paths |

Three access modes: direct AWS access (explicit read-only resource grants), mediated access (Bedrock, email and other business-aware operations through ACP), prohibited (no authority or credentials). ACP must not proxy all data access. Report coverage per capability, not blanket compliance. ACP availability is required for mediated operations; direct permitted operations and local computation may continue.

## 3. Repository and public distribution

```text
agent-control-plane/
  README.md
  LICENSE
  NOTICE
  CONTRIBUTING.md
  CODE_OF_CONDUCT.md
  SECURITY.md
  CHANGELOG.md
  IMPLEMENTATION_STATUS.md
  AGENTS.md
  package.json
  pnpm-lock.yaml
  apps/
    website/                 # public marketing/docs
    console/                 # authenticated customer application
  services/
    control-api/
    model-gateway/
    tool-gateway/
    run-api/
    iam-controller/
    telemetry/
    reporting-api/
    approvals/
    aggregates/
  packages/
    contracts/               # JSON schemas, OpenAPI, generated types
    config/                  # Markdown parser, canonicalizer, validation
    policy/                  # pure deterministic evaluator
    aws-adapters/            # Bedrock and connector interfaces
    iam-policy-compiler/
    sdk-js/                  # SigV4 client and telemetry helpers
    metrics/                 # calculations and rollups
    ui/                      # shared accessible components
  infra/
    cdk/
    release/                 # portable CloudFormation packaging
  config/defaults/
    organisation.md
    agent-card-template.md
    policy-baseline.md
    permissions-boundary.md
    models.md
    roles.md
    budgets.md
    evaluation-template.md
    tools.md
    dashboards/{ceo,cfo,cto,compliance}.md
  examples/
    standalone-lambda-agent/   # independent deployment; not installed with ACP
    external-sdk-agent/
    agentcore-integration/
  integrations/{aws-lambda,aws-agentcore,aws-ecs,github-actions}/
  scripts/{install,upgrade,doctor,backup,restore,uninstall,release}.ts
  docs/{architecture,deployment,configuration,security,integrations,operations,adr}/
  tests/{integration,e2e,security,fixtures}/
  .github/workflows/
```

Recommended licence: Apache-2.0, including the patent grant, unless the project owner selects another licence before publication. Include dependency notices, SPDX identifiers, security reporting policy, contribution guide and release process. No compulsory telemetry or phone-home. Customer data stays in the customer account except explicitly enabled external integrations. The public website is hosted in the project maintainer's separate AWS account, not installed into each customer environment.

GitHub release artifacts: versioned source archive, install CLI/package, region-specific portable CloudFormation templates and assets where supported, manifest of SHA-256 digests, SBOM, release notes, migration notes and provenance. Publish immutable versioned assets; never use a mutable `latest` URL for an already installed stack. CI must not use long-lived AWS keys: use GitHub OIDC with repo/ref-scoped roles. Require maintainer approval for production release and DNS changes.

## 4. Installation and operational lifecycle

### 4.1 Installation paths

Canonical developer/source install (CLI names are implementation contracts, not existing commands):

```bash
git clone https://github.com/OWNER/agent-control-plane.git # replace OWNER with confirmed GitHub owner
cd agent-control-plane
corepack enable
pnpm install --frozen-lockfile
aws sso login --profile my-aws-profile
pnpm ac install --profile my-aws-profile --region us-east-1 --name agent-control-plane --admin-email admin@example.org
```

The installer MUST run preflight, show account/region, resources, potential charges, model prerequisites and required IAM changes, then request confirmation unless explicit noninteractive flag is passed. It compiles and bundles assets, runs CDK bootstrap if needed (with explicit permission), deploys, seeds defaults idempotently, reports the console URL, and runs smoke tests. Existing CDK bootstrap resources must not be replaced or deleted. Never require root AWS account credentials. Existing admin invitation is reused rather than silently reset.

Default region `us-east-1` is a suggested first tested commercial region, not a residency recommendation. Make region an explicit user choice and verify model availability; support at least one fully tested region before release. No cross-region inference by default. If selected model requires cross-region routing, disclose possible destinations and require explicit policy approval. Do not auto-accept model EULAs or silently subscribe to a paid model. Some model access requires provider-specific steps and Marketplace permissions; report remediation without granting Marketplace subscription permissions to runtime roles.

### 4.2 Launch in AWS (packaged release)

AWS supports CloudFormation quick-create links. Provide a second, optional non-developer installation path on the website once verified: choose a supported region and release version, open the AWS Console quick-create link for a **portable** CloudFormation template in that region, review parameters and acknowledge named IAM resources, deploy in the customer's account. The customer pays AWS directly. The project is not a managed SaaS.

A normal CDK synthesis output referencing a customer bootstrap asset bucket is not a universal one-click template. The release pipeline MUST construct a separately tested portable package: publish Lambda ZIPs and templates to immutable release-prefix S3 objects in each supported region, arrange correct cross-account read permissions for deployment assets, remove CDK bootstrap dependencies from the portable variant, and package UI static files via a verified custom-resource deployer or equivalent. Use integrity checks, bounded permissions and idempotent create/update/delete handling; do not expose customer buckets. Verify the package in a fresh AWS account with no prior CDK bootstrap. If this path is not complete, hide the launch button and publish the source installation path only. Source installer is the V1 release blocker; console launch is a separately gated enhancement.

### 4.3 Installation configuration

Inputs: stack name, region, admin email, optional customer console hostname/ACM certificate (CloudFront certificate must be in us-east-1), stage label, optional existing user pool binding, optional KMS key, log retention, model ID (optional until setup), monthly budget, data retention/deletion choice. Store deployment settings in a Markdown file with front matter, excluding credentials. DNS remains customer-managed; no requirement to buy or delegate a customer domain. Generated CloudFront hostname works immediately after distribution deployment. Print outputs and setup URL; do not promise exact provisioning time.

Setup wizard: first login → confirm organisation → review baseline → configure/validate model → enable demo or live inference → run sandbox example → invite users → register first actual agent. Installation succeeds even when Bedrock access is pending, with explicit degraded feature status. No production agent may call a model until an approved model passes preflight.

### 4.4 Stack layout and upgrades

Use `foundation` (state, auth, keys), `application` (APIs/functions/queues), `console` (distribution/UI) stacks, with stable logical IDs and names. Seed job must insert only missing defaults, never overwrite customer edits. Release schema migrations must be explicit, idempotent, tested and additive wherever possible. Back up data and export active config before upgrades. Publish compatibility matrix for API, config schema and application release versions. `doctor` checks resource health, IAM bindings, model access, queues, active config hashes and drift; no destructive automatic fixes.

`pnpm ac upgrade --version X.Y.Z` must show a change plan, deploy migrations and smoke-test. Provide rollback instructions; if a migration is irreversible, document restore procedure and block unattended downgrade. `uninstall` defaults to retaining state tables, config/audit bucket and keys; requires explicit confirmation for destructive purge and reports retained cost-bearing resources. Test uninstall in disposable accounts. Backup/restore must include config documents, state and version references; document restoration to a new installation, re-binding identities and rotating secrets. PITR is not a substitute for a tested restore procedure.

## 5. Markdown-first configuration contract

All product-configurable business definitions live in human-readable `.md` documents: organisation hierarchy, Agent Cards, policies, models, tools, budgets, role mapping, dashboards, evaluation definitions and deployment settings. Application code, build manifests, schemas, secrets, machine identities, audit data, live telemetry, approvals and run state are not Markdown configuration. Operational state belongs in DynamoDB; infrastructure code remains typed CDK. Credentials live in AWS managed secret/identity services.

Use YAML front matter for machine-readable settings, Markdown body for rationale and notes. **Never ask a model to interpret an enforcement rule from prose.** The executable policy comes exclusively from schema-validated structured front matter. Do not parse arbitrary expressions, execute JS, evaluate shell commands, render raw HTML or load external includes. Reject duplicate keys, aliases/anchors, unknown fields and oversized documents; use safe YAML parser settings and reject non-JSON scalar types. Use UTF-8, document size limit 256 KiB, canonical JSON serialization and SHA-256 content hashes. Monetary values are integer micro-USD; display rounded currency. Version each schema independently using integer `schemaVersion`; reject unsupported versions.

Source of truth: installed active Markdown revision in immutable, versioned S3 object plus a DynamoDB pointer to its revision/hash. GitHub ships defaults, not the live customer configuration. UI edits generate a new Markdown revision; CLI can export/import the same documents. All changes use the same validation and authorisation pipeline. A GitOps integration can be added later; V1 does not require Git credentials or a Git repository per customer.

Activation flow: upload draft → parse/validate → show diff and impact → authorised approval where required → transactionally update active pointer using expected revision → audit actor, time and hash. Validate referential integrity across the candidate snapshot; do not activate dangling tool/model references. Publish a manifest of active config document hashes and schema versions, with a monotonic revision. Policy-sensitive enforcement reads active revision from authoritative storage on every action, not a stale cache. Cache compiled content only by immutable hash. Fail closed if configuration cannot be verified. Rollback creates a new activation referencing a prior immutable revision; no history mutation. Separate content edits from release activation. Prevent direct S3 writes by ordinary users; restrict configuration writer role to control API.

### 5.1 Example organisation document

```markdown
---
kind: Organisation
schemaVersion: 1
id: default
name: My Organisation
currency: USD
timezone: Asia/Singapore
businessUnits:
  - id: operations
    name: Operations
  - id: finance
    name: Finance
requireIndependentReleaseApprover: true
---
# Organisation
Configure local departments and reporting timezone here.
```

### 5.2 Basic Agent Card (V1)

```markdown
---
kind: AgentCard
schemaVersion: 1
id: invoice-review
name: Invoice Review Agent
businessUnitId: finance
businessOwnerUserId: user-123
technicalOwnerUserId: user-456
risk: medium
purpose: Review invoice data and prepare an exception summary.
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
permissionsRef: invoice-review-permissions
modelRefs: [primary-model]
toolRefs: [fixture-invoices, draft-email]
budgetRef: standard-agent
successMetric: reviewed_invoice_accepted
benefitMethod: capacity_released
---
# Invoice Review Agent
## Purpose
Review invoice data and prepare an exception summary.
## Limitations
Does not pay invoices or change accounting records.
```

IDs are stable machine-safe identifiers; validate uniqueness. Owner references resolve to active human identities; require both owners before release. Agent ID does not encode deployment stage. Versioned release manifest separately captures Agent Card revision, external artifact digest, deployment binding, optional prompt hash, approved tools/models, evaluation results and build provenance. Live status, runtime metrics, timestamps and owner display names are joined from state; do not rewrite the Agent Card on every execution. Show both Markdown and rendered structured view. Advanced Model Cards are later; V1 model catalogue captures sufficient provider, model and policy metadata.

### 5.3 Model catalogue

```markdown
---
kind: ModelCatalogue
schemaVersion: 1
models:
  - id: primary-model
    provider: aws-bedrock
    modelId: REPLACE_WITH_VERIFIED_REGION_MODEL_ID
    inferenceRegion: us-east-1
    originJurisdiction: unknown
    hostingJurisdictions: [US]
    weightAvailability: unknown
    enabled: false
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: null
      outputMicroUsdPerMillionTokens: null
      sourceUrl: null
      effectiveDate: null
---
# Models
Populate verified metadata and pricing before enabling live inference.
```

Provider origin, model developer jurisdiction, hosting location and inference routing are distinct attributes. Unknown metadata must not satisfy a policy requiring a known value. A model alias maps to an exact verified model ID or explicitly approved inference profile; no implicit fallback. Pricing supports additional token classes (cache reads/writes, reasoning where separately billed) and versioned rate snapshots. If a billing class is unsupported or price unknown, mark cost incomplete; block budget-controlled production inference until a defensible upper bound is configured. Default demo mode requires no paid model.

### 5.4 Policy document

```markdown
---
kind: PolicySet
schemaVersion: 1
id: enterprise-baseline
rules:
  - id: deny-unregistered
    action: run.start
    match: {registered: false}
    effect: deny
  - id: model-allowlist
    action: model.invoke
    match: {modelApproved: false}
    effect: deny
  - id: deny-record-write
    action: tool.invoke
    match: {capability: system_of_record_write}
    effect: deny
  - id: email-approval
    action: tool.invoke
    match: {capability: external_email}
    effect: require_approval
  - id: sandbox-no-real-side-effects
    action: tool.invoke
    match: {stage: sandbox, realSideEffect: true}
    effect: deny
  - id: permit-approved-model
    action: model.invoke
    match: {modelApproved: true}
    effect: allow
  - id: permit-approved-read
    action: tool.invoke
    match: {capability: read_only, toolApproved: true}
    effect: allow
---
# Enterprise baseline
Default deny. No direct record writes. External email requires approval.
```

This is a sample of the syntax, not the full shipped rule set. The implementation must also explicitly grant approved run starts, sandbox fixture/draft tools and authorised approval-gated tool paths; unmatched actions remain denied. Policy matcher supports only documented typed fields and operators (`equals`, `in`, `notIn`, `exists` or equivalent fixed equality syntax), no arbitrary code or regex on secrets. Define a closed action and capability vocabulary. Match fields are derived by trusted server code, not assertions supplied by agents. Enterprise, business unit, agent and stage policies combine as deny > require approval > allow; a lower layer cannot expand an upstream ceiling. Baseline permissions AND scoped agent grants must both permit an action; absence of grant denies. An approved exception is an explicit scoped, expiring enterprise policy revision, not a bypass flag. Non-editable platform invariants (authentication, stage isolation, audit, approval binding) cannot be removed in Markdown.

### 5.5 Additional documents

- `budgets.md`: organisation default 100 USD/month and agent default 10 USD/month for initial live trials, configurable; sandbox default 2 USD/month/agent; hard per-run maximum tokens and calls, max concurrency and timeout. Set amounts only after explicit administrator confirmation; no implicit AWS account spending cap. Use UTC calendar month for enforcement periods, display local timezone for reporting.
- `roles.md`: mapping from Cognito groups to a closed set of application permissions, not arbitrary IAM JSON. Built-in minimum admin recovery permissions cannot be removed accidentally. No ability to confer machine AWS credentials via UI.
- `tools.md`: IDs, fixed adapter types, input/output schema refs, capability classification, allowed resource IDs, timeout, risk, stage availability, secret ARN reference (optional), idempotency support. Never allow arbitrary HTTP URLs or arbitrary tool code from Markdown.
- `evaluation-template.md`: cases, fixture references, assertion types, thresholds, required human review, version. Fixtures stored in private S3, not necessarily Markdown. No live sensitive production data by default.
- `dashboards/*.md`: role-specific layouts, labels, approved metric IDs, supported chart types, columns, date presets. No SQL, scripts, arbitrary URLs or unrestricted data access.
- `permissions-boundary.md` and per-agent `permissions.md`: bounded capability definitions, resource allowlists, mediated/prohibited modes and role template references. Compile to validated IAM policies; never apply arbitrary user-supplied IAM JSON.
- `release.md`: external artifact digest, source commit, stage binding and evaluation references. No workflow definitions or executable agent prompts are required by ACP.

Each schema MUST ship with examples, JSON Schema, editor validation errors pointing to field paths, migration tests and documentation. Defaults should be editable without application redeployment.

## 6. Identity, permissions and agent registration

### 6.1 Human identities

Use Cognito user pool with administrator invitation, no public self-registration, MFA and password recovery. Use hosted OAuth authorization code flow with PKCE; no browser client secret. Validate access-token issuer, client ID, expiry, token use and group membership at API boundary. Store tokens in memory where practical; no application secrets in the frontend. Enforce server-side business unit and resource scopes, not only navigation visibility. Role mappings are additive except explicit denial and separation-of-duties rules.

| Role | Read scope | Mutations |
|---|---|---|
| CEO | Organisation summaries, Agent Cards | None by default |
| CFO | Cost, budgets, benefit records and Agent Cards | Propose budgets; validate benefits; activate budget changes if granted |
| CTO | Estate, technical runs, versions, health | Register agents, approve releases, suspend agents, manage model catalogue if granted |
| Compliance | Policies, capabilities, audit, coverage | Approve policy revisions and exceptions; suspend agents; designated approvals |
| Agent owner | Assigned agents, their sandbox and relevant run summaries | Draft cards, run sandbox, submit releases; cannot self-approve production by default |
| Approver | Assigned pending actions only | Approve/reject exact action |
| Administrator | Installation and identity administration | Invitations, group membership, bindings, setup and recovery |

Allow multiple roles per user, but explicit separation-of-duties checks override combined roles. Admin access does not automatically approve financial or outbound actions. Protect last administrator from accidental removal. Provide documented break-glass AWS operator procedure; actions outside the application trust boundary are not guaranteed to be audited by the application itself. Use CloudTrail to monitor privileged AWS changes where configured.

### 6.2 Machine identity

For AWS workloads use API Gateway AWS_IAM authorisation and SigV4. Register a binding from an AWS IAM role ARN to an agent ID and stage. Resolve authenticated caller from trusted API Gateway request context; canonicalize assumed-role session ARN safely against the exact registered role and account/partition. Do not trust caller-supplied agent ID, stage, principal ARN or permissions. Test actual HTTP API request-context behaviour against AWS; if a stable binding cannot be safely resolved, change the authorizer or use an explicitly authenticated token exchange with the same trust guarantees. Require one role per agent/stage for fully managed external agents. Never issue long-lived AWS access keys from console.

Every managed agent receives a distinct role per stage; provision sandbox and production roles via a narrowly scoped IAM controller or import existing roles after verification. Use deterministic role names/path, ownership tags and immutable role principal ID where available; detect deletion/recreation. Trust policies must be runtime-specific (Lambda service principal for the reference integration), never broad account trust. Reject role reuse across agents/stages. Do not trust caller-declared version or identity.

Registration wizard: define purpose, unit, owners and risk → select external runtime → define typed capability grants → provision or bind stage roles → independently deploy workload → verify identity, permissions and deployment → register candidate → collect sandbox evidence → approve production. No application code deployed by ACP.

### 6.2.1 IAM compiler and controller (MUST)

Use AWS SDK v3 in a separate privileged Lambda; management API submits validated desired-state requests, not raw IAM documents. Scope controller to ACP-owned role/policy paths and ownership tags, require the approved permissions boundary on creation, prohibit self-modification and unrestricted PassRole, and isolate gateway/installer/admin roles. Validate policy size and resource ARNs; use least privilege and explicit deny where necessary, not just an implicit boundary. Preserve customer-owned roles unless explicit adoption authorised. Restrict developer and deployment identities from removing/replacing boundaries, mutating protected policies or assigning alternate roles; enforce scoped iam:PassRole and approved runtime/deployment paths. For stronger deployments use dedicated workload accounts and reviewed SCPs, not mandatory for standalone installations. SCPs restrict, not grant, permissions; do not deploy broad organisation policies automatically.

Default workload policy allows only required ACP machine API routes and explicitly approved runtime/logging and read-only resource actions. Explicitly deny direct Bedrock InvokeModel and InvokeModelWithResponseStream (also cover other enabled inference paths, including asynchronous/batch and marketplace or alternative APIs where applicable), unauthorised role assumption, IAM privilege escalation, direct mediated SES/tool access, access to ACP tables or production connector secrets. Review resource policies, session grants, alternate service principals, indirect invocation and credential paths; an implicit permissions boundary alone is insufficient in some resource-policy cases. A policy compiler must reject unsupported capability definitions rather than silently grant broad access. Do not grant an agent arbitrary Lambda invocation or task creation as a workaround. Verify actual provider APIs and action names before release.

### 6.2.2 Desired versus observed permissions (MUST)

Store desired policy revision/hash, compiled policy hashes, role ARN and principal ID, trust policy, boundary ARN/version, attached and inline policies, deployment binding, last observation, evidence and drift status. Read actual AWS configuration on registration, on demand and on scheduled reconciliation; optionally consume CloudTrail/EventBridge changes. Paginate AWS APIs and record incomplete checks. IAM propagation is eventual: mark pending verification until observed and negative tests pass. Use Access Analyzer validation and IAM simulation where available, but neither replaces actual denied-call tests under the workload role. Show effective-capability evidence, not a claim of exhaustive IAM simulation. Drift marks affected capability unverified and blocks mediated calls when critical identity or boundary drift is detected; do not overwrite unrelated customer roles. Reconciliation is report-first by default; repair ACP-owned configuration only through audited explicit approval. Provide a scoped role onboarding CDK example for each supported runtime; V1 fully verified reference runtime is Lambda, other runtimes integration recipes only until tested.

### 6.2.3 Network and deployment enforcement

Default IAM-managed profile is intentionally low-overhead and not a guarantee against arbitrary internet calls. Restricted profile requires workload VPC/private subnets, no unrestricted NAT/internet, constrained endpoints and endpoint/resource policies, controlled egress destinations, verified connector credentials and restrictions on deployment/network changes. Document cost and operational prerequisites; test bypass attempts. ACP cannot force all independently deployed AWS resources into registration absent account/deployment governance. Report unmanaged workload discovery as out of scope for V1.

### 6.3 Control coverage

Every Agent Card must display one of: `managed`, `integrated`, `observed`, `unverified`. Managed means verified Agent Control Plane enforcement for documented capabilities, not all possible operations in the AWS account. Integrated means some requests flow through gateway but alternative paths may exist. Observed means telemetry only. Unverified means no successful integration evidence. Track separate coverage for model calls, tool calls, approvals and telemetry; record last verification time and evidence type. Only show controls as enforced where there is verified coverage. Do not report 100% organisation-wide coverage based solely on registered agents; denominator is registered estate unless independently inventoried.

## 7. Agent development, sandbox and production lifecycle

### 7.1 States and versioning

Agent lifecycle: `draft` → `sandbox_ready` → `in_review` → `production_active` → `suspended` or `retired`. Agent can have one active production release and multiple draft versions concurrently. Version state: `draft`, `tested`, `submitted`, `approved`, `active`, `superseded`, `rejected`, `withdrawn`. Separate agent state from individual version state. Retired agent retains historical metrics but cannot run. Use monotonic revision numbers for optimistic concurrency and immutable release IDs for deployed versions.

Each release manifest captures card/config revisions, workflow/prompt hashes, model/tool bindings, test run IDs, test results, approval decisions, creator, creation time, active-from time, source commit or artifact digest where applicable. Production never reads mutable draft prompts. Rollback activates a previously approved release only after revalidation against current policy, model catalogue, tool permissions and availability. Emergency suspension takes effect on all new actions and pending approvals; cancellation of already dispatched external calls is best-effort and must be clearly displayed.

### 7.2 Sandbox semantics

The user chooses Sandbox or Production in the agent workspace. Sandbox has its own run namespace, limits, fixtures, role bindings, cost reporting and credentials. Sandbox cannot reference production secrets, production write tools or real outbound email. V1 defaults to synthetic inputs and fixture-backed connectors; real Bedrock inference optional within sandbox budget. If a real read-only connector is enabled for sandbox in a future version, it must be independently scoped and authorised. Do not copy production payloads into sandbox automatically.

The external sandbox application owns its test inputs, prompts, execution, scheduling and state. ACP exposes scoped fixture connectors, policy checks, model calls and evaluation evidence ingestion. The console may create a test request/manifest for an external pipeline to consume, but must not invoke, schedule or execute agent code. No run button that implies ACP launches agent workloads.

Reference integration: **Invoice Review Agent**, deployed separately using its own CDK stack and Lambda functions for sandbox and production. Its application logic reads a synthetic invoice fixture, invokes ACP model gateway, validates structured output and requests a controlled notification. Default email adapter is simulated; real SES is optional and explicitly enabled. Include teardown, separate role bindings and external durable resume example. Do not install this example with ACP.

### 7.3 Run telemetry, not execution state

`POST /agent/v1/runs` registers a run against a verified stage binding and eligible release. It returns an opaque run ID; it does not start an agent. Require a valid run for mediated calls, but every call rechecks current authority. Keep reported run state, heartbeats, action records and observed gateway metrics. External agent owns checkpoints, workflow retries, timeouts and resumption. ACP can mark stale telemetry unknown, not assert that an external process stopped. Distinguish self-reported completion from observed gateway events and verified business outcomes. Use SQS/outbox only for ACP-owned approval dispatch, telemetry aggregation and reconciliation, never for agent execution. Conditional idempotent transitions and conservative handling of ambiguous external side effects remain mandatory.

### 7.4 Release process

1. External developer builds immutable artifact and registers candidate with source commit and SHA-256 digest.
2. Independent CI/CD deploys candidate to sandbox using sandbox role; registers actual runtime resource/version and reports evaluation results.
3. ACP validates evidence, stage isolation, configuration and required thresholds; independent reviewer approves immutable manifest including digest, policy revision, role and target.
4. External production pipeline retrieves manifest through a narrowly scoped deployment identity; verifies exact digest and current approval. Deploys approved artifact using protected production role and records resulting resource ARN/version and observed code hash.
5. ACP independently verifies deployment binding (Lambda GetFunction/qualifier and code hash, role and relevant configuration for V1). Only then activates the production release pointer. Unverified bindings cannot receive managed production gateway access.
6. Use immutable published Lambda versions and a controlled alias/trigger, protect update/alias permissions and prevent alternate production deployment. Prefer release-specific workload roles if concurrent releases otherwise share an indistinguishable principal. A self-reported version is not attestation; if runtime evidence cannot distinguish releases, require exclusive active binding and deployment controls or mark version enforcement unverified. Design a controlled deployment transition that blocks mediated calls until new binding verified; do not promise zero-downtime releases in V1.
7. Existing runs obey current restrictions; old release requests fail after binding revoked unless explicitly approved draining policy. Rollback is authorisation of a previously approved digest after current-policy revalidation, followed by external deployment and verification. ACP never deploys or rolls back application code itself.

Provide GitHub Actions OIDC integration with scoped repo/ref/environment trust and protected production environment; no long-lived keys. Document pipeline permissions, artifact integrity, race conditions and external runtime verification. For unsupported runtimes, show release linkage as unverified.

### 7.5 Suspension semantics

Capability suspension blocks new mediated authorisations immediately after committed policy state, including pending approvals. Identity suspension can apply scoped explicit IAM denies to direct access (eventual propagation). Optional runtime adapter may disable new invocations, e.g. Lambda reserved concurrency zero, only with operator approval and scoped permissions; not required V1. No guarantee of termination of in-flight work or local computation. Bulk suspend by agent, business unit, model or capability; audit and require explicit resume with revalidation.

## 8. Runtime enforcement and gateways

### 8.1 Request decision algorithm

For every model/tool action, resolve authenticated workload → agent/stage → run and release → current suspension status → current active policy/config revision → trusted adapter capability and target → agent-specific grant → policy decision → atomic budget/quota reservation as applicable → audit attempt → execute or create approval → record outcome and usage. Return stable machine-readable reasons. Deny by default. Reject unknown actions, malformed requests, missing config, invalid credentials and unavailable authorisation storage. No automatic fallback to a provider or tool outside approved bindings.

Use consistent reads for authoritative control state. For actions that dispatch external effects, conditionally verify current policy/release/suspension revision at dispatch authorisation and immediately before dispatch where possible. There is inherently a race between authorisation and an external network call; define revocation semantics as preventing future dispatch authorisations after the committed policy change, not guaranteeing reversal of an in-flight side effect. Log policy revision and dispatch authorisation timestamp. Pending approvals must be re-evaluated against current policy at execution.

### 8.2 Model gateway

Expose one non-streaming V1 inference endpoint accepting typed messages, model alias, max output tokens, run ID, idempotency key and supported parameters. Bedrock Converse is primary adapter; do not expose arbitrary Bedrock operation selection. Validate model capability, max input size, output cap, region and approved inference profile. No arbitrary client-supplied model IDs, system tool definitions or provider URLs. Model prompts and responses are not persisted by default; only operational metadata and permitted redacted diagnostic samples. Reject unsupported multimodal inputs in V1 rather than silently dropping them. Models may suggest tool actions but gateway does not execute them automatically; external agent submits separate authorised tool requests.

Capture provider request ID, effective model ID, token classes reported, latency, status and pricing snapshot. Model usage estimates must be distinguishable from exact provider-reported tokens and reconciled actual billing. Handle throttling and provider errors predictably; retry only under defined budget and idempotency rules. No streaming in V1 to reduce reservation and lifecycle complexity.

### 8.3 Tool gateway

Ship three adapters: synthetic fixture read, synthetic draft/outbox, optional SES email. Provide documented adapter interface for customer developers to add enterprise read-only connectors. A production connector must have fixed destination/configuration, typed schema, capability classification, constrained credential and idempotency contract. A connector capable of writing records is not read-only merely because the UI calls it read-only. For generic HTTP integrations in later versions enforce destination allowlist, HTTPS, redirect restrictions, DNS/IP validation, SSRF protection and response limits. No arbitrary HTTP fetch tool in V1.

Example policy outcomes: approved model call allowed; disabled model blocked; non-approved model developer jurisdiction blocked when policy demands; model of unknown origin denied if known origin required; system-of-record write denied; external email requires approval; sandbox real email denied. Store and show blocked reasons without exposing secrets or sensitive content. If a tool is unsupported, report `unsupported_tool` and never simulate successful production execution.

### 8.4 Human-in-the-loop approval

Approval record stores exact normalized action payload hash, tool ID and adapter version, target, recipient, subject, body or relevant parameters, agent/run/version, policy revision, creation and expiry times, requester, required approver role and state. Sensitive action payload stored encrypted with narrowly scoped access and configured retention. Approver sees the exact action, not an LLM-generated summary alone. Any content change invalidates approval and creates a new request. Approval is single-use, expiring and bound to the specific operation and agent. Reject self-approval where required, stale or duplicate decisions, changed parameters, suspended agents or newly forbidden actions. Never allow approval to override an explicit deny.

Use conditional transition `pending → approved/rejected/expired`, then outbox job to recheck and dispatch. Use stable external idempotency key where provider supports it. SES SendEmail does not provide a general application idempotency guarantee: if send result is ambiguous, mark `outcome_unknown`, require operator reconciliation, and do not blindly retry. Exactly-once external delivery cannot be promised across all integrations. Audit every transition. Approval inbox notifications are optional and must not themselves expose sensitive payloads.

### 8.5 Budgets and quotas

Budget enforcement is application-level, separate from AWS Budgets alerts. Use integer micro-USD and DynamoDB transactional updates to reserve worst-case estimated model cost against both agent-stage and organisation limits before dispatch. Include all concurrent reservations; use conditional checks and bounded retries under contention. Reserve using conservative input token upper bound, requested maximum output tokens and all applicable rate classes; if no sound bound is available, deny production invocation or require an explicitly documented cap supported by provider semantics. Reconcile reservation with reported usage in an idempotent transaction; release unused reservation. On ambiguous provider completion, retain conservative reservation until reconciliation or operator decision, never quietly free it and retry. Carry the original budget period ID through settlement, including month boundaries. Agent, stage and global limits all apply. Daily/per-run limits may also be enforced as counters.

Guarantee only that **known controlled requests are admitted within configured reservation limits**. Provider billing, unforeseen metering, infrastructure, taxes, commitments, external calls or bypassed usage may differ. Alert if actual usage exceeds reservation; block further requests when limits exceeded. Display model inference cost separately from estimated infrastructure and manually entered costs. No universal hard AWS account spending cap. Budget changes use authorised configuration activation and audit. Provide controls for maximum concurrent runs, max calls and token ceilings, rate limits, daily alerts and pause on unexpected spend.

## 9. Data model and storage access patterns

Use separate DynamoDB tables where retention or IAM boundaries differ. Avoid a generic single-table design if it obscures access controls. Every key starts with installation or organisation scope as appropriate even though V1 is single organisation; every stage-dependent entity carries explicit stage. Use stable UUID/ULID IDs for events and runs. All timestamps UTC ISO-8601; money integer micro-USD; token counts nonnegative integers. Prevent unbounded arrays and item growth; use separate items for actions/events.

| Entity/table | Primary key and important attributes | Access patterns |
|---|---|---|
| Agents | agentId; owners, unit, state, active release, revision | List/paginate by unit/status; detail; owner lookup |
| Releases | agentId + releaseId; immutable manifest | List versions, resolve active, retrieve pinned release |
| Bindings | canonical role ARN; principal ID, agentId, stage, release binding, coverage | Resolve authenticated principal; revoke binding |
| IAM desired/observed | agentId + stage; role, policy hashes, verification, drift | Reconcile, inspect, audit |
| Deployment evidence | agentId + releaseId; artifact digest, runtime ARN/version, observed hash | Verify activation and drift |
| Configuration | document ID + revision; active manifest pointer; S3 key/hash | Resolve active revision, history, conditional activation |
| Runs | runId; agentId, stage, releaseId, status, timestamps | Per-agent time index; status/time stale telemetry index |
| Gateway actions | runId + actionId; attempt, payload hash, result status | Trace run, conditional idempotency, reconciliation |
| Approvals | approvalId; state, expiry, scoped approver, payload ref | Pending queue by role/unit; run history; expiration |
| Usage ledger | eventId; model, tokens, price snapshot, micro-cost | Agent/day, model/day, replay/dedup, reconciliation |
| Budget counters | scope + period; spent, reserved, limit, revision | Atomic reserve/settle per org and agent-stage |
| Benefits | agentId + benefitId; period, type, amount, evidence, validation | Agent/period and finance review |
| Evaluations | evaluationRunId + caseId; version, score, evidence | Release acceptance and trend |
| Audit | partitioned date + event ID; actor, action, target, before/after refs | Chronological filter by agent/action, export |
| Aggregates | scope + period + metric; count, sums, watermark | Executive dashboards, reconciliation |
| Outbox | eventId; status, nextAttemptAt, lease | ACP approval/telemetry dispatcher and recovery |

Define GSIs from documented query paths; avoid unbounded table scans for dashboards. Use pagination with opaque continuation cursors; page sizes bounded. GSIs are eventually consistent: do not use for enforcement or release pointers. Use strongly consistent base-table reads and conditional transactions on authoritative state. For multi-document activation validate candidate snapshot then atomically change a single manifest pointer with expected revision. S3 objects immutable by application permissions; versioning on, private access, no broad bucket grants. Use DynamoDB PITR, lifecycle for temporary payloads, configurable retention for operational traces, no deletion of audit records through normal UI. Audit is append-only within application boundary; optional S3 Object Lock archive for stronger tamper resistance, not silently enabled because retention can prevent deletion. AWS root/admin can ultimately alter resources unless external governance prevents it.

## 10. HTTP API and SDK contracts

Publish OpenAPI definitions, generated types, examples, auth requirements, input limits and status codes. Use `/api/v1` for human APIs and `/agent/v1` for IAM-authenticated machine APIs. JSON responses use `{data, meta}` for successful lists, stable error shape `{error:{code,message,requestId,retryable}}`. Do not leak stack traces. Idempotency keys scoped to authenticated agent, stage, route and normalized request hash; same key + different payload returns 409. Use request IDs and correlation IDs; trace IDs are not credentials.

| Route | Behaviour |
|---|---|
| GET /api/v1/me | Roles, scopes, installation status |
| GET/POST /api/v1/agents | List scoped agents / register draft |
| GET/PATCH /api/v1/agents/{id} | Detail / save draft with expected revision |
| GET/POST /api/v1/agents/{id}/versions | List / create candidate |
| POST /api/v1/agents/{id}/versions/{v}/test | Record external test request and manifest; no execution |
| POST /api/v1/agents/{id}/versions/{v}/submit | Submit immutable candidate |
| POST /api/v1/agents/{id}/versions/{v}/approve | Authorised review decision |
| POST /api/v1/agents/{id}/versions/{v}/activate | Activate verified externally deployed release |
| POST /api/v1/agents/{id}/suspend | Stop future controlled actions |
| POST /api/v1/agents/{id}/resume | Explicit authorised resume with revalidation |
| GET /api/v1/agents/{id}/permissions | Desired and observed IAM, evidence and coverage |
| POST /api/v1/agents/{id}/permissions/reconcile | Request scoped IAM verification |
| POST /api/v1/agents/{id}/permissions/apply | Authorised validated desired-state change |
| GET /deploy/v1/agents/{id}/releases/{v}/manifest | Scoped CI/CD identity retrieves approved artifact manifest |
| POST /deploy/v1/agents/{id}/releases/{v}/evidence | External pipeline submits deployment evidence for independent verification |
| POST /deploy/v1/agents/{id}/releases/{v}/evaluations | External sandbox pipeline submits test evidence |
| GET /api/v1/runs/{id} | Scoped run detail and trace |
| GET /api/v1/config | List active document metadata |
| GET/POST /api/v1/config/{id}/revisions | History / upload draft |
| POST /api/v1/config/{id}/validate | Validate and preview impact |
| POST /api/v1/config/{id}/activate | Conditional authorised activation |
| GET /api/v1/approvals | Scoped approval inbox |
| POST /api/v1/approvals/{id}/decision | Exact action decision |
| GET /api/v1/dashboards/{role} | Allowed aggregate metrics and completeness |
| POST /api/v1/agents/{id}/benefits | Enter benefit evidence |
| POST /api/v1/benefits/{id}/validate | Finance validation |
| GET /api/v1/audit | Scoped filter and paginated events |
| GET /api/v1/health | Authenticated installation health |
| POST /agent/v1/runs | Register reported run under bound workload and eligible release (no execution) |
| POST /agent/v1/runs/{id}/model | Controlled Bedrock inference |
| POST /agent/v1/runs/{id}/tools/{toolId} | Controlled tool request |
| GET /agent/v1/runs/{id}/actions/{actionId} | Poll approval/tool outcome |
| POST /agent/v1/runs/{id}/complete | Report technical and functional outcome |
| POST /agent/v1/runs/{id}/outcomes | Report separately identified business outcome |

Add heartbeat/event and approved configuration retrieval machine endpoints, all scoped to authenticated binding. Deployment APIs use separate IAM identities and cannot invoke models or approve their own release. Add explicitly documented endpoints for installation setup, user invitations, role binding, model preflight and metric drill-down. Return 401/403 for authentication/authorisation, 409 for state conflicts, 422 for validation, 429 for quotas/throttling, 503 for unavailable dependencies. A valid asynchronous action may return 202 with action/run ID and status URL. Policy denial returns 403 with reason code; waiting approval returns 202, not a denial. Authorise every resource ID against scope to prevent IDOR. Never trust an externally reported success as independently verified business benefit.

SDK TypeScript example (target interface):

```ts
const ac = new AgentControlPlaneClient({
  endpoint: process.env.AGENT_CONTROL_ENDPOINT!,
  region: process.env.AWS_REGION!,
  // Default AWS credential provider chain; no static keys.
});
const run = await ac.startRun({ idempotencyKey: taskId });
try {
  const output = await ac.invokeModel(run.id, {
    model: 'primary-model', messages, maxOutputTokens: 512,
    idempotencyKey: `${taskId}:model:1`
  });
  const action = await ac.invokeTool(run.id, 'draft-email', {
    input: validatedDraft(output), idempotencyKey: `${taskId}:draft:1`
  });
  // For waiting approval, persist run/action ID and resume after polling.
  if (action.status === 'waiting_approval') return;
  await ac.completeRun(run.id, { technicalStatus: 'succeeded' });
} catch (e) {
  await ac.completeRun(run.id, { technicalStatus: 'failed' });
  throw e;
}
```

SDK must handle SigV4, pagination, typed errors, bounded retries, timeouts and explicit handling of approval statuses. Provide a durable resume example rather than suggesting an application should hold an HTTP request open for human approval. SDK does not bypass permission or budget checks. Optional OpenTelemetry export accepts scoped trace metadata; deduplicate events and mark externally supplied data as self-reported. No ingestion of prompts or secrets by default.

## 11. Evaluation, metrics and financial reporting

### 11.1 Basic evaluation framework

Default tests include schema-valid output, required fields, exact/contains match for known fixture assertions, max latency/cost, required policy denial and approval behaviour, no real sandbox side effects. Deterministic tests are primary for V1. Optional model-based evaluation must be labelled probabilistic, separately costed and cannot grant authority. Test datasets versioned and immutable for release evidence. Allow multiple evaluations of a candidate; acceptance criteria explicitly state required cases and threshold. Store pass/fail/unknown and sample size. Show data completeness and evaluator version. Do not infer agent business success from technical completion.

### 11.2 Metrics dictionary

| Metric | Definition |
|---|---|
| Registered agents | Count of non-retired registry entries; distinguish draft and production |
| Active production agents | Active production release, not suspended/retired |
| Run count | Unique started runs by period and stage |
| Technical success rate | Successful terminal technical runs / eligible terminal technical runs; excludes in-progress; display blocked and cancelled separately |
| Functional success rate | Passed functional evaluations / evaluated eligible outputs |
| Business success rate | Successful verified business outcomes / verified outcomes; disclose coverage of all eligible runs |
| Human intervention rate | Runs with at least one approval/escalation / runs eligible for metric |
| Token consumption | Provider-reported input/output and supported additional token classes, deduplicated |
| Model cost | Sum of versioned usage × corresponding price rates |
| Cost per run | Attributed operating cost / eligible run count |
| Cost per success | Attributed operating cost / successful outcomes of explicitly identified type |
| Budget utilisation | (Settled spend + outstanding reservation) / active limit |
| Policy blocks | Unique blocked action decisions; separate attempted retries |
| Compliance coverage | Registered agents with evidence of specified enforcement, not entire unknown estate |
| Verified gross benefit | Finance-approved monetary benefits, excluding double counting |
| Net operating benefit | Verified gross monetary benefit minus attributed recurring operating cost |
| Operating ROI | (Verified gross benefit − operating cost) / operating cost × 100; N/A if zero/unknown denominator |
| Investment payback | Cumulative verified net operating benefit vs recorded one-time investment; N/A until sufficient data |

Store metric definitions centrally, including denominator, stage, attribution period and completeness. Dashboard default production only, explicit switch to sandbox or combined. Distinguish UTC enforcement periods from local reporting periods. Avoid averaging percentages across agents without denominator weighting. No annualised value by default; if displayed, label extrapolation and show assumption. Display unknown as N/A rather than zero. Cost estimates may not match invoices; do not label as AWS actual bill unless reconciled.

### 11.3 Benefit workflow

Agent owner enters benefit type, period, quantity, unit value, amount, evidence, assumptions and attribution identifier. Categories: realised cost saving, capacity released, revenue uplift, avoided cost, working capital, quality, risk. Capacity released remains hours or non-cash value until Finance explicitly validates conversion; working capital improvement is not automatically P&L benefit. Prevent duplicate attribution using unique benefit references and finance review. Finance can approve, reject or request correction. Corrections create a new version, retaining earlier decisions. CFO dashboard separates claimed, validated and realised benefit, estimated inference cost, manually attributed operating cost and initial investment. No ROI on insufficient cost or benefit data without a clear provisional label.

### 11.4 Aggregation

Use immutable event IDs and idempotent aggregation workers. Maintain day/month rollups by agent, unit, stage, model and organisation for bounded metric set. Store watermark and freshness timestamp. Reconcile from ledger periodically and detect divergence; aggregate failure must not disable enforcement. Corrected outcomes append correction event or version, not double count. Default aggregation cadence approximately five minutes, configurable within sensible bounds; show stale data warning. Dashboard API accepts date range, scoped filters and known metric IDs, not arbitrary queries.

## 12. Application UI requirements

Design: professional enterprise console, restrained neutral palette, accessible contrast, responsive layout, clear loading/empty/error states, keyboard navigation, semantic tables and charts with text alternatives. No flashy chatbot UI. Default dashboard metrics derived from actual data. Seed demo fixtures only with explicit demo mode; persistent banner and separate demo records. A fresh production installation shows meaningful zero/empty states and setup next steps.

Navigation: Overview | Agents | Sandbox & Releases | Approvals | Models & Tools | Policies | Finance | Audit | Settings. Render only permitted sections; server still enforces every permission. Search and filter agent registry by status, owner, unit, model and control coverage. Dashboard links drill down to relevant filtered registry or runs. Export scoped CSV of metrics and Markdown configuration; protect spreadsheet formula injection in CSV exports.

### 12.1 Default dashboards

| CEO | CFO | CTO | Compliance |
|---|---|---|---|
| Registered/active agents | Model spend and total known cost | Active/suspended/degraded agents | Coverage by enforcement capability |
| Adoption by unit | Spend by agent/unit/model | Run volume and technical success | Agents missing owners or approvals |
| Validated vs claimed value | Budget utilisation/reservations | Latency, failures, tokens | Policy decisions and block reasons |
| Net operating benefit | Cost per success | Model dependencies and versions | Pending and expired approvals |
| Business outcome coverage | Validated benefits and ROI | Release queue and recent changes | Policy revision and exceptions |
| Trend and top contributing agents | Investment and payback when known | Agent health and incidents | Audit drill-down and export |

Dashboard Markdown example:

```markdown
---
kind: Dashboard
schemaVersion: 1
id: cfo
requiredRole: cfo
period: last_30_days
stage: production
widgets:
  - type: kpi
    metric: model_cost_usd
    title: Model inference spend
  - type: kpi
    metric: verified_gross_benefit_usd
    title: Validated benefit
  - type: line
    metrics: [model_cost_usd, verified_gross_benefit_usd]
    groupBy: day
  - type: table
    metrics: [model_cost_usd, budget_utilisation, operating_roi]
    groupBy: agent
---
# CFO dashboard
Costs are attributed estimates unless reconciled to provider billing.
```

### 12.2 Agent detail screen

Header: name, ID, status, stage, risk, coverage, business unit and both named owners. Tabs: Overview/Agent Card, Runs, Models & Tools, Evaluations, Cost & Value, Versions, Policies & Audit. Overview shows purpose, active release, run counts, token and cost trends, technical/functional/business success separately, approval rate, budget and benefit validation state. Show permission summary, desired versus observed IAM, role ARN, boundary, drift evidence, runtime binding and exact policy revision, last run and last owner review. Buttons for sandbox registration, submit release, suspend, rollback authorisation and export conditional on permission and state. Suspension requires confirmation and impact summary; emergency stop remains quick.

### 12.3 Policy and approval screens

Policy console displays baseline, unit/agent overlays and effective decision preview. Provide editable structured form or raw Markdown editor with side-by-side rendered preview, field errors, diff, impact and activation review. Include examples for model jurisdiction restriction, closed-weight restriction, read-only access and outbound approval. Preview impacted registered agents; do not promise exact future action coverage. Show configuration history and audit. Approval inbox displays exact requested action, requester, agent version, target, expiry, policy reason and approve/reject with comment. Do not show an approval button when policy denies action.

### 12.4 Sandbox and release workspace

Display immutable active production release alongside editable draft. Choose fixture references, export external evaluation manifest, inspect submitted redacted results, compare cost/quality/version changes, submit review. Show pending approvals and active run states without requiring page refresh (polling allowed). Make clear whether actual model inference or synthetic provider was used. No production promotion by simple save. Provide diff and release timeline. For all agents show integration verification, desired versus observed IAM, external deployment and artifact evidence. Never launch agent code from the console.

## 13. Public website: agentcontrolplane.app

Build a fast, static, responsive public site. Separate website from customer console; no customer data, login or control API on public domain by default. Host public site in maintainer account using private S3 + CloudFront + ACM certificate in us-east-1 and existing DNS provider or Route 53 by explicit owner action. Route apex and www as desired; do not assume DNS ownership is configured. Use HTTPS, security headers, no tracking by default. Deploy site via CI only after maintainer authorises AWS and DNS changes.

### 13.1 Information architecture

- Home `/`: clear value proposition, diagram, six capabilities, dashboard screenshots marked illustrative until generated from actual demo, deployment CTA.
- `/architecture`: AWS components, control/action plane, coverage limits and security model.
- `/docs`: installation, quickstart, configuration, Agent Cards, sandbox/releases, SDK, policies, deployment and operations.
- `/deploy`: source installation commands, supported versions/regions, prerequisites, AWS cost categories and verified Launch in AWS option if available.
- `/security`: threat model, data handling, disclosure process, control limitations.
- `/roadmap`: V1 scope, planned features and public contribution links.
- `/community`: GitHub, issues, contribution guide, licence, releases.

Home copy:

> **Agent Control Plane**  
> The open-source enterprise control plane for AI agents.  
> Know every registered agent. Control what it can do. Measure what it delivers.  
> Deploy in your own AWS account, with standard Agent Cards, executive dashboards, enforceable policies and external sandbox and release governance. Run agents independently.

Primary CTA: **Deploy to AWS** (documentation or verified console launch). Secondary CTA: **View source on GitHub** (only actual published repository URL; otherwise development build uses an explicit unpublished label). Third CTA: **Explore documentation**. Show "Open source • Self-hosted • AWS-first". Explain that customer pays AWS charges and no Agent Control Plane service subscription is required. No fabricated customer logos, certifications, download counts or security claims. Provide metadata, sitemap, robots.txt and accessible diagrams. Documentation sourced from repository Markdown to minimise drift; test links at build time.

## 14. Security, resilience and privacy

### 14.1 Threat model and controls

| Threat | Required mitigation |
|---|---|
| Prompt injection or hostile agent output | Treat outputs as untrusted; deterministic model/tool grants and typed input validation |
| Agent spoofing or stage spoofing | SigV4, exact registered role mapping, server-derived agent/stage |
| Gateway bypass | Scoped IAM/credentials, verified workload boundaries and deployment restrictions, explicit external egress requirements and coverage labels |
| Approval tampering/replay | Canonical payload hash, single-use conditional transition, expiry, recheck policy |
| Privilege escalation/IDOR | Server-side RBAC and object-level scopes, separate human/machine routes |
| Policy tampering | Immutable versions, authorised activation, conditional revision checks, audit |
| Sandbox escape | No agent code in ACP; external isolation and fixture-only connectors; no production credentials; stage-scoped identities |
| Secret leakage | Secrets Manager, no secrets in Markdown/logs, scoped IAM, redaction |
| SSRF/exfiltration | Fixed tool destinations; no arbitrary URL/tool execution; explicit egress controls for customer agents |
| Runaway spend | Atomic reservations, per-run limits, concurrency limits, alarms, suspend |
| Duplicate delivery | Idempotency, transactional outbox, conservative handling of unknown external outcomes |
| Audit alteration | Append-only app permissions, backups, optional independent archive, CloudTrail monitoring |
| Dependency compromise | Lockfile, SBOM, vulnerability scanning, review, signed/provenance-backed releases where practical |
| Web injection | Escape Markdown, CSP, strict CORS, XSS tests, no raw HTML rendering |
| Denial of service | API throttling, request size limits, concurrency ceilings, queues, DLQ and alarms |

No patient, employee, financial record or confidential customer data in default demo or public project logs. Default request/response content retention disabled; allow explicitly enabled redacted diagnostic samples with expiry and role-based access. Approval payloads are an exception where exact action content is required, encrypted and access restricted. Define retention defaults: logs 30 days, operational run summaries 90 days minimum configurable, temporary payloads 7 days or earlier when not needed, approval payloads 30 days after closure configurable, audit metadata 365 days minimum configurable. Preserve active release/config history required for verification. TTL asynchronous, not an exact deletion deadline. Document backups and archival retention separately. No compliance certifications implied. Support region selection and data routing disclosure; customers remain responsible for suitability.

### 14.2 Reliability targets and limitations

Initial targets (engineering goals, not contractual SLA): p95 registry/aggregate API under 1 second for normal small estate excluding cold starts and model calls; policy decision overhead p95 under 300 ms in same region under test load; 100 registered agents, 20 concurrent controlled runs, 10,000 model actions/day as initial load-test profile; dashboards updated within approximately five minutes during healthy operation. Measure actual results in deployed environment, report failures and adjust limits. Use AWS managed multi-AZ capabilities where available; V1 single region and no automatic regional failover. Define recovery target after real restore tests; don't advertise unverified RPO/RTO. Set Lambda timeout and concurrency per service, SQS visibility timeout, DLQ alarm, throttling alerts, budget reservation reconciliation and health checks. Control UI failure should not disable independently healthy gateway functions; authoritative policy-store failure must fail closed. No dependency on public website availability after installation.

### 14.3 AWS cost model

Do not promise a fixed monthly cost. Main drivers: model inference (often largest at meaningful usage), Lambda duration/requests, API Gateway requests, DynamoDB reads/writes/storage/backups, S3 and CloudFront traffic, Cognito active users/MFA, CloudWatch logs/metrics, optional SES and secrets. Baseline avoids always-on RDS/ECS, NAT gateways and dedicated clusters. Optional private networking/KMS/advanced audit can materially increase idle cost. Provide region-specific estimate script or documented AWS Pricing Calculator worksheet, with date and workload assumptions; show infrastructure vs agent-attributed inference. Include examples for idle, 10 agents and 100 agents, calculated using current verified AWS rates at implementation time; no hardcoded stale prices presented as current. Tag resources `Project=AgentControlPlane`, `Installation`, `Environment`, `ManagedBy`; enable cost allocation tags only with customer permission.

## 15. Testing and release acceptance

### 15.1 Test pyramid and environments

Unit: parser, schema validation, policy matching/precedence, permission scopes, money arithmetic, reservation accounting, lifecycle state machines, metric formulas, idempotency and redaction. Integration: local DynamoDB or equivalent test harness plus AWS contract tests in disposable stack. E2E: Playwright using synthetic fixtures, sign-in and roles, full register/test/release/operate workflow. Security tests include negative cases and actual AWS caller identity verification. CI validates CDK synth, CloudFormation lint, IAM policy review, dependency scan, lint, types, tests and build. Cloud tests use separate disposable account/region where possible, explicit budgets and cleanup. Mock tests alone cannot certify AWS install or enforcement.

### 15.2 Mandatory acceptance matrix

| ID | Test / expected result |
|---|---|
| A01 | Fresh AWS source install provisions working console, identity, API, storage, queues and defaults; no manual resource creation beyond documented permissions/prerequisites |
| A02 | Setup works without model activation; demo clearly labelled; live inference blocked until model verified |
| A03 | Existing installation re-run is idempotent; customer Markdown changes preserved |
| A04 | CEO/CFO/CTO/compliance views display role-appropriate actual data; unauthorised API access denied |
| A05 | Agent registration requires valid owners for production; duplicate IDs rejected |
| A06 | Unregistered IAM principal denied; sandbox role cannot claim production stage; forged headers ignored |
| A07 | Approved Bedrock model can be invoked using real AWS gateway; disallowed model blocked before provider call |
| A08 | Model origin/weight policy rejects unknown metadata when explicit known value required |
| A09 | Record write denied and no connector execution occurs; approved fixture read allowed |
| A10 | Sandbox cannot send real outbound mail or access production credentials |
| A11 | External email approval binds exact recipient/content; modification, replay, expiry and self-approval rejected as configured |
| A12 | Revoked policy or suspended agent blocks pending approval dispatch and future controlled actions |
| A13 | Concurrent budget reservations cannot exceed configured admission limit; settle/release idempotently |
| A14 | Ambiguous provider or external action result recorded and not automatically repeated |
| A15 | Invalid Markdown, duplicate keys, unknown rules and dangling references cannot activate |
| A16 | Policy activation uses expected revision; conflicting update returns 409; audit contains old/new hashes |
| A17 | Draft changes do not alter active production release; independent approval required |
| A18 | Failed evaluation prevents release; tested approved version activates; rollback revalidates current policy |
| A19 | ACP approval dispatch and telemetry recover after duplicate SQS delivery without duplicate committed effects; external agent owns resume |
| A20 | Token/cost metrics reconcile to usage ledger; dashboard shows N/A for unverified benefit or incomplete cost |
| A21 | Finance validates benefit; capacity hours not automatically counted as realised cash savings |
| A22 | Cross-agent and cross-stage IDOR attempts fail; logs contain no raw prompts/credentials by default |
| A23 | External observed agent not mislabelled as fully controlled; coverage limitations visible |
| A24 | Backup and restore exercised; upgrade tested; uninstall retains data by default |
| A25 | Public site builds, documentation links valid, no fabricated claims, source installation documented |
| A26 | Model/tool requests fail closed when authoritative policy storage unavailable |
| A27 | Load test and cost estimate recorded with measured results; operational alarms tested |
| A28 | If one-click advertised: fresh-account portable CloudFormation deployment tested with no CDK bootstrap; update and delete tested |
| A29 | Agent suspension stops new dispatch authorisations; UI explains already in-flight actions may finish |
| A30 | Release includes source, lockfile, licence, SBOM, reproducible commands and implementation status |

Additional mandatory architecture acceptance tests:

| ID | Test / expected result |
|---|---|
| A31 | ACP core stack has no agent runtime, workflow interpreter, agent execution queue or agent code deployment permission; standalone example stack is separately installed and removed |
| A32 | Actual sandbox and production workload roles cannot call Bedrock directly (including streaming); mediated request succeeds only for eligible binding |
| A33 | Managed agent cannot alter its role/boundary, assume arbitrary role, access ACP internal tables, retrieve production connector secrets or directly send mediated SES email |
| A34 | Restricted deployment identity cannot pass an unapproved role or mutate protected role/boundary; verify with actual AWS negative tests |
| A35 | IAM drift, role deletion/recreation and incomplete verification are detected and displayed; critical detected drift prevents new mediated authorisation |
| A36 | Sandbox workload cannot use production identity or credentials; production version spoofing cannot authorise an unapproved artifact |
| A37 | External CI/CD refuses unapproved or modified digest; activation requires verified Lambda version/hash/role; rollback requires external redeployment and evidence |
| A38 | Removing SDK does not restore prohibited AWS access; permitted local work and direct read-only calls remain explicitly outside ACP run control |
| A39 | Registered-only and IAM-managed profiles never claim network non-bypass; optional restricted profile claims require tested egress evidence |
| A40 | Suspension blocks new mediated calls but does not claim to terminate external runtime or reverse already dispatched actions |

For each test retain command, environment, expected/actual result and evidence (sanitised logs). Mark unexecuted AWS tests `NOT_RUN`, not passed. Release blocker if critical tests fail. If operator credentials are unavailable, deliver source and local test results with precise AWS validation steps, not false claims of production readiness.

## 16. Implementation sequence for coding agent

### Milestone 0 — Foundations

Create monorepo, licence proposal, AGENTS.md, package scripts, contracts, ADRs, CI and docs skeleton. Establish config schemas and API contract before UI. Confirm actual AWS runtime support, IAM request context and model access. Deliver `pnpm install`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm synth` working in clean checkout.

### Milestone 1 — Installation and registry

Deploy IaC foundation/application/console skeleton; Cognito invitation, RBAC, registry CRUD, Markdown import/export, seed defaults, health and CLI. Public site initial build. Demonstrate empty production console and registered draft Agent Card. Do not defer infrastructure until end.

### Milestone 2 — Enforcement and external workload integration

Implement identity bindings, policy evaluator, model catalogue/preflight, Bedrock adapter, tool gateway, budget reservation, audit, IAM compiler/controller and drift checks, SQS/outbox and approval flow. Test deny paths before live provider calls. Deliver external SDK example and independently deployed fixture example.

### Milestone 3 — Agent sandbox and release management

Implement external stage bindings, immutable artifact manifests, evaluation evidence ingestion, independent approval, CI/CD verification, activation, suspension and rollback authorisation. Verify current policy overrides older release grants and production is unaffected by draft edits. Add workspace screens.

### Milestone 4 — Dashboards and value

Implement usage ledger, aggregates, metric definitions, financial benefit validation and four standard dashboards. Drill-down and CSV export. Verify against synthetic known datasets and real model usage metadata. Add audit and compliance UX.

### Milestone 5 — Distribution and operational hardening

Finish website, docs, SDK, installer/upgrade/backup/uninstall/doctor, security tests and live AWS acceptance. Build immutable release artifacts and optionally portable CloudFormation launch. Finalise limitations and support matrix. Do not publish or deploy public site until owner authorises it.

At every milestone, create runnable increments and update `IMPLEMENTATION_STATUS.md` with implemented, tested, not run, known limitations, decision log and next actions. No placeholder buttons, fake metrics or silent TODOs in release scope. Use feature flags only when disabled functionality is clearly absent from the user experience.

## 17. V1 defaults checklist

| Setting | Default |
|---|---|
| Installation | One organisation, one account/region, one production-labelled console |
| Agent stages | Sandbox and production governance built in; execution external |
| Model | None enabled until preflight and explicit activation; synthetic demo available |
| Model routing | Explicit allowlist, no automatic fallback or cross-region inference |
| Tool permissions | Default deny; fixture read/draft available in sandbox; record writes denied |
| Real outbound email | Disabled; if enabled requires exact human approval |
| Sandbox | Synthetic fixtures, no production secrets or real side effects |
| Release | Independent review after required tests |
| Budgets | Configurable trial defaults; confirm before live use; fail closed on limits |
| Observability | Metadata only, no raw prompts/responses by default |
| Dashboard | CEO, CFO, CTO, Compliance; production metrics by default |
| Identity | Admin invites users; MFA; AWS IAM for workloads |
| IAM desired/observed | agentId + stage; role, policy hashes, verification, drift | Reconcile, inspect, audit |
| Deployment evidence | agentId + releaseId; artifact digest, runtime ARN/version, observed hash | Verify activation and drift |
| Configuration | Markdown + validated YAML front matter, versioned and audited |
| Deletion | Retain important state on uninstall unless explicitly purged |
| Public project telemetry | Off; no mandatory outbound dependency |

## 18. Future roadmap (not release blockers)

V1.1: additional safe connector adapters, AgentCore Gateway/Runtime deeper integration, OIDC/SAML federation, streaming inference, improved pricing reconciliation, richer model cards, GitOps synchronisation, policy impact simulation. V2: advanced evaluation, comparison and canary release, stronger isolated execution accounts, reusable agent patterns, portfolio-company aggregate reporting without underlying sensitive data, multi-provider inference, richer FinOps and optimisation recommendations. Hosted managed service only if product-market fit warrants it; preserve self-hosted path. No future feature may weaken deterministic enforcement or require a central proprietary service.

## 19. Official references and verification notes

The following AWS documentation was checked during preparation of this specification (2 December 2026). Exact service APIs, quotas, regional support and pricing must be verified again during implementation. Other technology choices above are proposed engineering decisions, not claims that integrations have already been built.

- AWS CDK bootstrapping: https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html
- AWS CDK deployment and assets: https://docs.aws.amazon.com/cdk/v2/guide/deploy.html
- CloudFormation quick-create links: https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cfn-console-create-stacks-quick-create-links.html
- Bedrock model access and provider prerequisites: https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html
- Bedrock inference prerequisites: https://docs.aws.amazon.com/bedrock/latest/userguide/inference-prereq.html
- Bedrock inference profile prerequisites: https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html
- AgentCore developer guide: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/
- AgentCore observability: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/observability.html
- AgentCore identity: https://docs.aws.amazon.com/IAM/latest/UserGuide/workload-identity-agentcore.html
- Additional implementation references to consult: AWS API Gateway HTTP API IAM authorisation, Cognito OAuth/JWT validation, DynamoDB transactions/PITR, SQS Lambda event source mappings, SES sending restrictions, CloudFront OAC and ACM regional requirements, GitHub Actions AWS OIDC and Apache-2.0 licence text.

## 20. Definition of done and outstanding owner decisions

Deliver a clean repository checkout that builds, tests and can install a real self-hosted Agent Control Plane instance in AWS. An authorised operator must be able to create an agent, deploy an independent sandbox workload, report a sandbox test, approve and verify an externally deployed production release, invoke an approved Bedrock model through the gateway, observe cost and token metrics, demonstrate a hard policy denial, demonstrate a human approval without bypass, suspend the agent, and view the four standard executive dashboards. All configuration definitions are exportable as Markdown. Public site and documentation build from the same repository. The implementation report must distinguish actual live AWS tests from simulated tests.

Owner decisions before public release: confirm GitHub organisation/repo and Apache-2.0 licence; confirm domain/DNS control and public site AWS account; select first supported regions and preferred model(s); approve default trial budget and data retention; decide whether one-click distribution is mandatory for initial launch or a follow-on. This specification recommends source deployment as the mandatory first release and one-click only when portable packaging is verified. No domain ownership, repository creation, AWS provisioning or live implementation has been performed in preparing this document.

**End of specification.**


## 21. Architecture decision record — no agent runner (normative)

This revision supersedes the original runner-based V1 design. ACP is a self-hosted AWS-native management and enforcement plane. Agent runtime and application deployment are independent. TypeScript/Node.js Lambda is the ACP implementation default. V1 uses inline Bedrock gateway mediation for measurable hard controls; direct IAM-authorised inference is a future profile, not a bypass switch. Direct read-only AWS data access may be authorised separately. ACP-owned queues and state are only for control transactions and telemetry. The public domain is `agentcontrolplane.app`; repository name is `agent-control-plane`; GitHub owner and package namespace remain to be confirmed.

Implementation decisions carried forward: Apache-2.0 proposal, single installation with external sandbox/production stages, optional independent ACP UAT, Markdown/YAML configuration, bounded non-streaming inference, default IAM-managed onboarding and optional stronger restricted-network profile. Do not represent the proposed domain, repository, package, deployment or AWS tests as operational until verified.

Additional AWS references to verify at implementation time:
- [IAM permissions boundaries](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_boundaries.html)
- [IAM policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html)
- [IAM PassRole](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)
- [Lambda versions](https://docs.aws.amazon.com/lambda/latest/dg/configuration-versions.html)
- [Lambda VPC networking](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc.html)
- [API Gateway IAM authentication](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-access-control-iam.html)
