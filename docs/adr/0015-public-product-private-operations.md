# ADR 0015 — Public product repository, private project operations

**Status:** Accepted (December 2026)

## Decision
- This repository is the sole canonical product source and is self-sufficient: a third party can clone, inspect, test,
  build and install ACP into their own AWS account without any private code, project-owned service, private package
  registry or licence server.
- The marketing website, official release validation and publication, project-owned AWS environments (website, release
  hosting, engineering, demo) and operational runbooks are maintained privately by the maintainers. They consume this
  repository by exact commit or by immutable release artifacts and never fork product logic.
- The website renders a pinned commit of `docs/`, so product documentation stays canonical here.
- Releases follow *build once, validate, promote* using the manifest contract in
  `packages/contracts/src/release-manifest.ts` (see `docs/operations/releases.md`). Public CI holds no cloud credentials
  and never publishes.
- Public history was initialised from a screened snapshot of the pre-split workspace (secret, privacy and branding scan,
  licence review); the pre-split history is retained privately for provenance.

## Consequences
- `apps/website` is not in this repository; the website build and its link checker live with the maintainers' operations.
- Generic security regression tests are public. Details of privately reported vulnerabilities stay private until
  coordinated disclosure, after which regression tests are added here.
- Tests in `tests/security/repository-hygiene.test.ts` enforce: no private references, no website source, no private
  registries, workflow least privilege and SHA pinning, and no runner primitives in core or services.
