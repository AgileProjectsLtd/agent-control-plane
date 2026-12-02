# ADR 0002 — TypeScript monorepo, pnpm, pinned toolchain

**Status:** Accepted

## Decision
- pnpm workspaces; exact dependency versions (`save-exact=true`); lockfile committed.
- TypeScript **6.0.3**, not 7.0.x: `typescript-eslint` 8.74 supports `<6.1`, and several tools still depend on the
  TypeScript JS API that the native TypeScript 7 compiler does not provide.
- Workspace packages are consumed as TypeScript source (`exports` → `src/index.ts`). Vitest, tsx and esbuild compile on
  the fly; Lambdas are bundled by esbuild. This avoids a per-package build graph.
- Node.js 22 LTS locally (engines `>=22.13`); Lambda runtime chosen by the infrastructure (Node.js 24 when supported by
  the pinned CDK version, otherwise Node.js 22) — see `infra/cdk`.
- JSON Schema (draft 2020-12) + Ajv for validation; TypeScript types generated with `json-schema-to-typescript`
  (`pnpm generate`). A test fails if generated files are stale.
