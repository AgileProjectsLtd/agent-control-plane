// SPDX-License-Identifier: Apache-2.0
// Release manifest contract shared by the public candidate build (`pnpm ac release`,
// `.github/workflows/build-candidate.yml`) and any independent verifier, including the
// project's private release validation. Verifiers should re-implement these checks rather
// than execute product code (see `pnpm ac verify-release` for the reference implementation).

export const RELEASE_MANIFEST_SCHEMA = 'acp-release-manifest/v1' as const;

export type ReleaseArtifactKind =
  | 'source-archive'
  | 'lambda-bundle'
  | 'cloudformation-template'
  | 'console-bundle'
  | 'sdk-package'
  | 'sbom'
  | 'dependency-licences'
  | 'release-notes';

export interface ReleaseArtifact {
  /** Path relative to the manifest directory; forward slashes, no `..`. */
  path: string;
  sha256: string;
  bytes: number;
  kind: ReleaseArtifactKind;
}

export interface ReleaseManifestV1 {
  schema: typeof RELEASE_MANIFEST_SCHEMA;
  product: 'agent-control-plane';
  version: string;
  sourceCommit: string;
  sourceRepository: string | null;
  build: {
    builtAt: string;
    builder: 'github-actions' | 'local';
    workflow: string | null;
    runId: string | null;
    runAttempt: string | null;
    nodeVersion: string;
    pnpmVersion: string | null;
  };
  artifacts: ReleaseArtifact[];
  schemaVersions: { configDocuments: number; api: 'v1'; releaseManifest: 1 };
  supported: { lambdaRuntime: string; nodeVersions: string; testedRegions: string[] };
  sbom: string;
  upgrade: { fromVersions: string; notes: string };
  notes: string[];
  provenance: { method: 'github-artifact-attestation' | 'none'; verifyCommand: string | null };
}

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/** Structural validation of a manifest (no filesystem access). Returns problems; empty means valid. */
export function validateReleaseManifest(m: unknown): string[] {
  const p: string[] = [];
  const x = m as Partial<ReleaseManifestV1>;
  if (!x || typeof x !== 'object') return ['manifest is not an object'];
  if (x.schema !== RELEASE_MANIFEST_SCHEMA) p.push(`schema must be ${RELEASE_MANIFEST_SCHEMA}`);
  if (x.product !== 'agent-control-plane') p.push('product must be agent-control-plane');
  if (typeof x.version !== 'string' || !SEMVER.test(x.version)) p.push('version must be SemVer');
  if (typeof x.sourceCommit !== 'string' || !/^[0-9a-f]{40}$/.test(x.sourceCommit)) p.push('sourceCommit must be a full 40-character commit SHA');
  const artifacts: unknown[] = Array.isArray(x.artifacts) ? x.artifacts : [];
  if (artifacts.length === 0) p.push('artifacts must be a non-empty array');
  const seen = new Set<string>();
  for (const item of artifacts) {
    if (!item || typeof item !== 'object') {
      p.push('each artifact must be an object');
      continue;
    }
    const a = item as Partial<ReleaseArtifact>;
    if (typeof a?.path !== 'string' || a.path.startsWith('/') || a.path.split('/').includes('..') || a.path.includes('\\')) p.push(`unsafe artifact path ${String(a?.path)}`);
    else if (seen.has(a.path)) p.push(`duplicate artifact ${a.path}`);
    else seen.add(a.path);
    if (typeof a?.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256)) p.push(`artifact ${String(a?.path)} has an invalid sha256`);
    if (!Number.isSafeInteger(a?.bytes) || (a?.bytes ?? -1) < 0) p.push(`artifact ${String(a?.path)} has an invalid size`);
  }
  if (typeof x.sbom !== 'string' || !seen.has(x.sbom)) p.push('sbom must reference a listed artifact');
  if (!artifacts.some((a) => (a as Partial<ReleaseArtifact> | null)?.kind === 'source-archive')) p.push('a source archive artifact is required');
  return p;
}
