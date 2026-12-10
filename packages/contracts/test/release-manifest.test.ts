// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { RELEASE_MANIFEST_SCHEMA, SEMVER, validateReleaseManifest, type ReleaseManifestV1 } from '../src/release-manifest';

const SHA = 'a'.repeat(64);
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

function manifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    schema: RELEASE_MANIFEST_SCHEMA,
    product: 'agent-control-plane',
    version: '1.2.3',
    sourceCommit: COMMIT,
    sourceRepository: null,
    build: {
      builtAt: '2026-01-01T00:00:00Z',
      builder: 'local',
      workflow: null,
      runId: null,
      runAttempt: null,
      nodeVersion: '22.13.0',
      pnpmVersion: null,
    },
    artifacts: [
      { path: 'source.tar.gz', sha256: SHA, bytes: 10, kind: 'source-archive' },
      { path: 'sbom/sbom.json', sha256: SHA, bytes: 0, kind: 'sbom' },
    ],
    schemaVersions: { configDocuments: 1, api: 'v1', releaseManifest: 1 },
    supported: { lambdaRuntime: 'nodejs22.x', nodeVersions: '>=22', testedRegions: [] },
    sbom: 'sbom/sbom.json',
    upgrade: { fromVersions: 'none', notes: '' },
    notes: [],
    provenance: { method: 'none', verifyCommand: null },
    ...overrides,
  };
}

describe('validateReleaseManifest', () => {
  it('accepts a well-formed manifest', () => {
    expect(validateReleaseManifest(manifest())).toEqual([]);
  });

  it.each([null, undefined, 'manifest', 42, false])('rejects a non-object (%s)', (value) => {
    expect(validateReleaseManifest(value)).toEqual(['manifest is not an object']);
  });

  it('reports every top-level structural problem of an empty object', () => {
    expect(validateReleaseManifest({})).toEqual([
      `schema must be ${RELEASE_MANIFEST_SCHEMA}`,
      'product must be agent-control-plane',
      'version must be SemVer',
      'sourceCommit must be a full 40-character commit SHA',
      'artifacts must be a non-empty array',
      'sbom must reference a listed artifact',
      'a source archive artifact is required',
    ]);
  });

  it('rejects wrong schema and product identifiers', () => {
    const p = validateReleaseManifest(manifest({ schema: 'acp-release-manifest/v2' as never, product: 'other' as never }));
    expect(p).toEqual([`schema must be ${RELEASE_MANIFEST_SCHEMA}`, 'product must be agent-control-plane']);
  });

  it.each(['1.2', 'v1.2.3', '01.2.3', '1.2.3-', '1.2.3+'])('rejects non-SemVer version %s', (version) => {
    expect(validateReleaseManifest(manifest({ version }))).toEqual(['version must be SemVer']);
  });

  it('rejects a non-string version', () => {
    expect(validateReleaseManifest(manifest({ version: 123 as never }))).toEqual(['version must be SemVer']);
  });

  it.each(['abc', COMMIT.slice(0, 39), COMMIT.toUpperCase(), 12345])('rejects source commit %s', (sourceCommit) => {
    expect(validateReleaseManifest(manifest({ sourceCommit: sourceCommit as string }))).toEqual([
      'sourceCommit must be a full 40-character commit SHA',
    ]);
  });

  it('rejects an empty artifacts array', () => {
    expect(validateReleaseManifest(manifest({ artifacts: [] }))).toEqual([
      'artifacts must be a non-empty array',
      'sbom must reference a listed artifact',
      'a source archive artifact is required',
    ]);
  });

  it.each(['/etc/passwd', '../escape', 'a/../../b', 'win\\path'])('rejects unsafe artifact path %s', (path) => {
    const m = manifest();
    m.artifacts.push({ path, sha256: SHA, bytes: 1, kind: 'release-notes' });
    expect(validateReleaseManifest(m)).toEqual([`unsafe artifact path ${path}`]);
  });

  it('rejects an artifact with a non-string path and reports its other fields', () => {
    const m = manifest();
    m.artifacts.push({ path: 7, sha256: 'nope', bytes: -1, kind: 'release-notes' } as never);
    expect(validateReleaseManifest(m)).toEqual([
      'unsafe artifact path 7',
      'artifact 7 has an invalid sha256',
      'artifact 7 has an invalid size',
    ]);
  });

  it('rejects null entries in the artifacts array without throwing', () => {
    const m = manifest();
    (m.artifacts as unknown[]).push(null);
    expect(validateReleaseManifest(m)).toEqual(['each artifact must be an object']);
  });

  it('reports non-array artifacts as problems instead of throwing', () => {
    for (const artifacts of ['x', {}, 42]) {
      expect(validateReleaseManifest({ ...manifest(), artifacts })).toEqual(expect.arrayContaining(['artifacts must be a non-empty array', 'a source archive artifact is required']));
    }
  });

  it('rejects duplicate artifact paths', () => {
    const m = manifest();
    m.artifacts.push({ ...m.artifacts[0]! });
    expect(validateReleaseManifest(m)).toEqual(['duplicate artifact source.tar.gz']);
  });

  it.each([SHA.toUpperCase(), 'a'.repeat(63), 5])('rejects invalid sha256 %s', (sha256) => {
    const m = manifest();
    m.artifacts[0]!.sha256 = sha256 as string;
    expect(validateReleaseManifest(m)).toEqual(['artifact source.tar.gz has an invalid sha256']);
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '10'])('rejects invalid size %s', (bytes) => {
    const m = manifest();
    m.artifacts[0]!.bytes = bytes as number;
    expect(validateReleaseManifest(m)).toEqual(['artifact source.tar.gz has an invalid size']);
  });

  it('accepts a zero-byte artifact', () => {
    const m = manifest();
    m.artifacts[0]!.bytes = 0;
    expect(validateReleaseManifest(m)).toEqual([]);
  });

  it('requires the sbom to reference a listed artifact', () => {
    expect(validateReleaseManifest(manifest({ sbom: 'missing.json' }))).toEqual(['sbom must reference a listed artifact']);
    expect(validateReleaseManifest(manifest({ sbom: undefined as never }))).toEqual(['sbom must reference a listed artifact']);
  });

  it('does not let an unsafe path satisfy the sbom reference', () => {
    const m = manifest({ sbom: '../sbom.json' });
    m.artifacts.push({ path: '../sbom.json', sha256: SHA, bytes: 1, kind: 'sbom' });
    expect(validateReleaseManifest(m)).toEqual(['unsafe artifact path ../sbom.json', 'sbom must reference a listed artifact']);
  });

  it('requires a source archive artifact', () => {
    const m = manifest();
    m.artifacts[0]!.kind = 'lambda-bundle';
    expect(validateReleaseManifest(m)).toEqual(['a source archive artifact is required']);
  });
});

describe('SEMVER', () => {
  it.each(['0.0.0', '10.20.30', '1.0.0-rc.1', '1.0.0+build.5', '1.0.0-alpha-1+sha.abc'])('accepts %s', (v) => {
    expect(SEMVER.test(v)).toBe(true);
  });
});
