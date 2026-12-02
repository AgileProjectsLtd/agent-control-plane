# Releases and verification

> **Status:** no official release has been published yet. The candidate build below has been run locally only.

Agent Control Plane uses **build once, validate, promote**:

1. **Candidate build (public).** A maintainer runs `.github/workflows/build-candidate.yml` on a reviewed commit of `main`.
   It runs the full checks, then `pnpm ac release --version X.Y.Z[-rc.N]`, which builds from the committed tree:

   | Artifact | Contents |
   |---|---|
   | `agent-control-plane-<v>-source.tar.gz` | `git archive` of the exact commit |
   | `lambda-bundles.tar.gz` | esbuild bundles for every Lambda (deterministic archive) |
   | `console-bundle.tar.gz` | built console SPA |
   | `cloudformation-templates.tar.gz` | CDK synthesis output (references CDK bootstrap assets; **not** a portable quick-create template) |
   | `acp-sdk-js-<v>.tgz` | SDK source package (TypeScript; not published to npm) |
   | `sbom.cdx.json` | CycloneDX 1.5 SBOM of production dependencies |
   | `dependency-licences.json` | production licence inventory |
   | `RELEASE_NOTES.md` | notes |
   | `release-manifest.json` | version, source commit, build run, artifact SHA-256 and sizes, schema versions, runtime, SBOM reference, upgrade range, provenance method |
   | `SHA256SUMS` | checksums of every file, including the manifest |

   The workflow then creates a GitHub artifact attestation (build provenance) for **every** file, including
   `release-manifest.json` and `SHA256SUMS`, with signer workflow `.github/workflows/build-candidate.yml`, and uploads
   the candidate as **one** workflow artifact named `release-candidate` whose root contains `release-manifest.json`,
   `SHA256SUMS` and every listed artifact. It does **not** publish anything and holds no cloud credentials.
2. **Independent validation (maintainers).** The maintainers verify the candidate's digests and provenance, deploy that
   exact candidate into an isolated AWS account, run the integration and security tests, test upgrade from the previous
   supported release and uninstall/cleanup, and record the results bound to the manifest's SHA-256.
3. **Promotion (maintainers, explicit approval).** Only a candidate whose validation passed is published, unchanged, as an
   immutable versioned GitHub release with checksums, SBOM and provenance. Versions are never overwritten; a defective
   release is marked and superseded by a new version.

## Verifying a candidate or release

```bash
pnpm ac verify-release --dir ./agent-control-plane-0.1.0 --expect-version 0.1.0 --expect-commit <40-hex-sha>
cd ./agent-control-plane-0.1.0 && sha256sum -c SHA256SUMS
gh run download <run-id> --repo <owner>/agent-control-plane --name release-candidate --dir ./agent-control-plane-0.1.0
gh attestation verify ./agent-control-plane-0.1.0/release-manifest.json --repo <owner>/agent-control-plane \
  --signer-workflow <owner>/agent-control-plane/.github/workflows/build-candidate.yml   # provenance
```

`verify-release` checks the manifest structure, safe paths, every artifact's size and SHA-256, that no unlisted files are
present and that `SHA256SUMS` matches. It never executes anything from the candidate. A checksum alone is not a signature;
the provenance attestation links the artifacts to the workflow run and source commit.

## Install paths

| Path | Downloads official release assets? | Status |
|---|---|---|
| **Source install** — clone, `pnpm install --frozen-lockfile`, `pnpm ac install` | No. Builds everything locally from source; needs only the npm registry and your AWS account | Implemented; not yet run against AWS |
| **Prebuilt release** — download a published release, verify, deploy its assets | Yes (public, immutable, versioned assets) | Not available until a release is published |
| **One-click CloudFormation launch** | Yes | Not implemented; must not be advertised (see `infra/release/README.md`) |

No path contacts a project-operated service at install or run time, and there is no licence check or telemetry.
