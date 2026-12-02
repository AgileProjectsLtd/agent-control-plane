# Markdown configuration documents

Every business definition in ACP is a human-readable Markdown file with YAML front matter: organisation, Agent Cards,
policies, models, tools, budgets, roles, dashboards, evaluation templates, permissions and deployment settings.
Defaults ship in `config/defaults/`. Operational state (runs, approvals, audit, telemetry) lives in DynamoDB, not
Markdown. Credentials never belong in Markdown.

## Structure

```markdown
---
kind: Organisation
schemaVersion: 1
id: default
name: My Organisation
...
---
# Organisation
Free-form rationale and notes.
```

- The **front matter** is the only machine-readable part. It is validated against a JSON Schema
  (`packages/contracts/schemas/<Kind>.schema.json`) with unknown fields rejected.
- The **body** is rationale. It is never interpreted by a model, never executed and rendered escaped (no raw HTML).

## Parsing rules

| Rule | Behaviour |
|---|---|
| Encoding and size | UTF-8 only, at most 256 KiB per document |
| Duplicate keys | Rejected |
| Anchors and aliases | Rejected |
| Custom tags (`!foo`, `!!binary`, …) | Rejected |
| Value types | JSON types only; YAML 1.2 core schema, so `yes` and `2026-01-01` are strings |
| Non-finite numbers, unsafe integers, non-string keys, `__proto__` | Rejected |
| Expressions, includes, scripts | Never evaluated |
| `schemaVersion` | Integer, versioned per kind; unsupported versions rejected |

Validation errors point to field paths, for example `/rules/3/effect: must be one of: allow, deny, require_approval`.

## Kinds and document IDs

| Kind | Document ID | Default file |
|---|---|---|
| `Organisation` | `organisation` | `organisation.md` |
| `ModelCatalogue` | `models` | `models.md` |
| `ToolCatalogue` | `tools` | `tools.md` |
| `Budgets` | `budgets` | `budgets.md` |
| `Roles` | `roles` | `roles.md` |
| `PermissionsBoundary` | `permissions-boundary` | `permissions-boundary.md` |
| `DeploymentSettings` | `deployment` | `deployment.md` |
| `PolicySet` | `policy.<id>` | `policy-baseline.md` |
| `AgentPermissions` | `permissions.<id>` | `permissions/*.md` |
| `EvaluationTemplate` | `evaluation.<id>` | `evaluation-template.md` |
| `Dashboard` | `dashboard.<id>` | `dashboards/*.md` |
| `AgentCard` | `agent-card.<id>` | `agent-card-template.md` (template only) |
| `Release` | (created through the release API) | — |

Agent Cards are versioned per agent through the registry API and pinned into releases; they are not activated in the
organisation manifest.

## Hashing

Each revision is hashed as SHA-256 over canonical JSON (recursively sorted keys) of the front matter and normalised
body. Monetary values are integer micro-USD (1 USD = 1,000,000).

## Revisions and activation

1. **Upload a draft**: `POST /api/v1/config/{id}/revisions` stores an immutable object in S3 and a revision record.
2. **Validate**: `POST /api/v1/config/{id}/validate` re-validates the candidate against the active snapshot,
   including referential integrity (no dangling model, tool, budget, permissions, evaluation or business unit
   references, including from registered Agent Cards), and returns a line diff and impact summary.
3. **Activate**: `POST /api/v1/config/{id}/activate` with `expectedManifestRevision`. The single active manifest
   pointer is replaced conditionally; a concurrent change returns **409**. The audit log records the actor and the
   before/after hashes.

Rollback is a new activation that references an earlier immutable revision; history is never mutated. Activating a
`PolicySet` needs `config.activate` or `config.activate.policy`; `Budgets` needs `config.activate` or
`config.activate.budget`. If `requireIndependentConfigApprover` is set in `organisation.md`, the activator must
differ from the revision author.

Enforcement reads the active manifest from authoritative storage on every action and fails closed if any document
cannot be verified.

## Export and import

`GET /api/v1/config-export` returns all active documents as Markdown (or JSON with `?format=json`). The CLI exposes
the same as `pnpm ac export` and `pnpm ac import` (CLI not yet verified on AWS). Imports go through the same
validation and activation pipeline. `pnpm validate-config` validates a directory locally.
