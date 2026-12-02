# ADR 0005 — Markdown configuration: immutable revisions and a single manifest pointer

**Status:** Accepted

## Decision
- Each document has a stable `docId` derived from kind and id (`organisation`, `models`, `tools`, `budgets`, `roles`,
  `deployment`, `permissions-boundary`, `policy.<id>`, `permissions.<id>`, `evaluation.<id>`, `dashboard.<id>`).
- Uploads create immutable revisions: content in the config bucket at `config/<docId>/<revision>-<sha256>.md`, metadata in
  the `config` table. Revision numbers are allocated with a conditional head record.
- Activation validates the whole candidate snapshot (schema, semantics, referential integrity including every registered
  Agent Card) and replaces a single `MANIFEST/ACTIVE` item conditioned on the expected manifest revision (409 on conflict),
  writing manifest history in the same transaction and auditing old/new hashes. Rollback is a new activation of an older
  revision.
- Enforcement reads the manifest pointer with a strongly consistent read on every request, and resolves documents by
  content hash; parsed documents are cached only by hash. Any hash mismatch or missing content fails closed (503).
- Agent Cards use the same immutable revision store (`agent-card.<id>`) but are not part of the manifest: releases pin
  an exact card revision and hash, so draft edits never change production behaviour.
- Content hash = SHA-256 of canonical JSON `{frontMatter, body}` (sorted keys, normalised line endings).
- Parser safety: YAML 1.2 core schema, unique keys, no aliases/anchors/custom tags, string keys only, JSON-only values,
  256 KiB limit, strict UTF-8, unknown fields rejected by `additionalProperties: false`.
