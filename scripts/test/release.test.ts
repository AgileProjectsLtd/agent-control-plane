import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RELEASE_MANIFEST_SCHEMA, type ReleaseManifestV1 } from '@acp/contracts';
import { describeArtifact, verifyReleaseDir, writeManifest } from '../release';
import { buildCycloneDx, componentsFromPnpmLicences, purl } from '../lib/sbom';

const COMMIT = 'a'.repeat(40);

function candidate(): string {
  const dir = mkdtempSync(join(tmpdir(), 'acp-rel-'));
  writeFileSync(join(dir, 'src.tar.gz'), 'source');
  writeFileSync(join(dir, 'sbom.cdx.json'), '{}');
  writeFileSync(join(dir, 'lambda-bundles.tar.gz'), 'bundles');
  const m: ReleaseManifestV1 = {
    schema: RELEASE_MANIFEST_SCHEMA, product: 'agent-control-plane', version: '0.1.0-rc.1', sourceCommit: COMMIT, sourceRepository: null,
    build: { builtAt: '2026-12-02T00:00:00.000Z', builder: 'local', workflow: null, runId: null, runAttempt: null, nodeVersion: 'v22', pnpmVersion: '10' },
    artifacts: [describeArtifact(dir, 'src.tar.gz', 'source-archive'), describeArtifact(dir, 'sbom.cdx.json', 'sbom'), describeArtifact(dir, 'lambda-bundles.tar.gz', 'lambda-bundle')],
    schemaVersions: { configDocuments: 1, api: 'v1', releaseManifest: 1 }, supported: { lambdaRuntime: 'nodejs24.x', nodeVersions: '>=22', testedRegions: [] },
    sbom: 'sbom.cdx.json', upgrade: { fromVersions: 'none', notes: '' }, notes: [], provenance: { method: 'none', verifyCommand: null },
  };
  writeManifest(dir, m);
  return dir;
}

describe('release candidate verification', () => {
  it('accepts an untouched candidate and checks expected commit/version', () => {
    const dir = candidate();
    expect(verifyReleaseDir(dir, { commit: COMMIT, version: '0.1.0-rc.1' })).toMatchObject({ ok: true, problems: [] });
    expect(verifyReleaseDir(dir, { commit: 'b'.repeat(40) }).ok).toBe(false);
    rmSync(dir, { recursive: true });
  });
  it('rejects a tampered artifact', () => {
    const dir = candidate();
    appendFileSync(join(dir, 'lambda-bundles.tar.gz'), 'x');
    const r = verifyReleaseDir(dir);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/sha256 mismatch for lambda-bundles.tar.gz/);
  });
  it('rejects unlisted files and missing artifacts', () => {
    const dir = candidate();
    writeFileSync(join(dir, 'extra.sh'), 'echo pwned');
    rmSync(join(dir, 'src.tar.gz'));
    const r = verifyReleaseDir(dir);
    expect(r.problems).toEqual(expect.arrayContaining(['unlisted file extra.sh', 'missing artifact src.tar.gz']));
  });
  it('rejects unsafe manifest paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-rel-'));
    writeFileSync(join(dir, 'release-manifest.json'), JSON.stringify({ schema: RELEASE_MANIFEST_SCHEMA, product: 'agent-control-plane', version: '1.0.0', sourceCommit: COMMIT, artifacts: [{ path: '../etc/passwd', sha256: '0'.repeat(64), bytes: 1, kind: 'source-archive' }], sbom: 'x' }));
    expect(verifyReleaseDir(dir).problems.join(' ')).toMatch(/unsafe artifact path/);
  });
});

describe('SBOM', () => {
  it('builds a CycloneDX 1.5 document from pnpm licence output', () => {
    const comps = componentsFromPnpmLicences(JSON.stringify({ MIT: [{ name: '@scope/a', versions: ['1.0.0'] }], 'Apache-2.0': [{ name: 'b', versions: ['2.0.0', '2.1.0'] }] }));
    expect(comps).toHaveLength(3);
    const bom = buildCycloneDx({ version: '0.1.0', commit: COMMIT, timestamp: 't', components: comps }) as any;
    expect(bom.specVersion).toBe('1.5');
    expect(bom.components[0].purl).toBe(purl('@scope/a', '1.0.0'));
    expect(bom.components[0].purl).toBe('pkg:npm/%40scope/a@1.0.0');
    expect(bom.serialNumber).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
