// SPDX-License-Identifier: Apache-2.0
// `pnpm ac release --version X.Y.Z` builds an immutable release CANDIDATE from a clean,
// committed tree: source archive, Lambda bundles, console bundle, synthesised templates,
// SDK source package, CycloneDX SBOM, licence inventory, notes, release-manifest.json and
// SHA256SUMS. It never publishes. Publication happens only after independent validation
// and maintainer approval (see SECURITY.md and docs/operations/releases.md).
//
// `pnpm ac verify-release --dir <path>` is the reference verifier for the manifest contract
// in packages/contracts/src/release-manifest.ts.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { RELEASE_MANIFEST_SCHEMA, SEMVER, validateReleaseManifest, type ReleaseArtifact, type ReleaseArtifactKind, type ReleaseManifestV1 } from '@acp/contracts';
import { requireOption, type ParsedCommand } from './lib/args';
import { CliError, sha256 } from './lib/io';
import type { Deps } from './lib/context';
import { buildCycloneDx, componentsFromPnpmLicences } from './lib/sbom';

export const MANIFEST_FILE = 'release-manifest.json';
export const SUMS_FILE = 'SHA256SUMS';

export function shaManifest(dir: string, files: string[]): string {
  return (
    files
      .sort()
      .map((f) => `${sha256(readFileSync(join(dir, f)))}  ${f}`)
      .join('\n') + '\n'
  );
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else out.push(relative(dir, p).split(sep).join('/'));
  }
  return out.sort();
}

export function describeArtifact(dir: string, path: string, kind: ReleaseArtifactKind): ReleaseArtifact {
  const buf = readFileSync(join(dir, path));
  return { path, sha256: sha256(buf), bytes: buf.length, kind };
}

/** Writes release-manifest.json and SHA256SUMS (covering every file including the manifest). */
export function writeManifest(dir: string, manifest: ReleaseManifestV1): void {
  const problems = validateReleaseManifest(manifest);
  if (problems.length) throw new CliError(`invalid release manifest: ${problems.join('; ')}`);
  writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(dir, SUMS_FILE), shaManifest(dir, listFiles(dir).filter((f) => f !== SUMS_FILE)));
}

export interface VerifyResult {
  ok: boolean;
  problems: string[];
  manifest?: ReleaseManifestV1;
  manifestSha256?: string;
}

/** Verifies a candidate directory against its manifest. Never executes anything from the candidate. */
export function verifyReleaseDir(dir: string, expect: { commit?: string; version?: string } = {}): VerifyResult {
  const problems: string[] = [];
  const mPath = join(dir, MANIFEST_FILE);
  if (!existsSync(mPath)) return { ok: false, problems: [`${MANIFEST_FILE} not found`] };
  const raw = readFileSync(mPath);
  let manifest: ReleaseManifestV1;
  try {
    manifest = JSON.parse(raw.toString('utf8')) as ReleaseManifestV1;
  } catch {
    return { ok: false, problems: ['manifest is not valid JSON'] };
  }
  problems.push(...validateReleaseManifest(manifest));
  if (expect.commit && manifest.sourceCommit !== expect.commit) problems.push(`sourceCommit ${manifest.sourceCommit} != expected ${expect.commit}`);
  if (expect.version && manifest.version !== expect.version) problems.push(`version ${manifest.version} != expected ${expect.version}`);
  const listed = new Set<string>();
  for (const a of manifest.artifacts ?? []) {
    listed.add(a.path);
    const p = join(dir, a.path);
    if (!existsSync(p)) {
      problems.push(`missing artifact ${a.path}`);
      continue;
    }
    const buf = readFileSync(p);
    if (buf.length !== a.bytes) problems.push(`size mismatch for ${a.path}`);
    if (sha256(buf) !== a.sha256) problems.push(`sha256 mismatch for ${a.path}`);
  }
  for (const f of listFiles(dir)) {
    if (f === MANIFEST_FILE || f === SUMS_FILE) continue;
    if (!listed.has(f)) problems.push(`unlisted file ${f}`);
  }
  const sumsPath = join(dir, SUMS_FILE);
  if (!existsSync(sumsPath)) problems.push(`${SUMS_FILE} not found`);
  else {
    const expected = shaManifest(dir, listFiles(dir).filter((f) => f !== SUMS_FILE));
    if (readFileSync(sumsPath, 'utf8') !== expected) problems.push(`${SUMS_FILE} does not match directory contents`);
  }
  return { ok: problems.length === 0, problems, manifest, manifestSha256: sha256(raw) };
}

const DETERMINISTIC_TAR = ['--sort=name', '--mtime=UTC 1970-01-01', '--owner=0', '--group=0', '--numeric-owner', '--format=gnu'];

async function tarGz(deps: Deps, srcDir: string, outFile: string): Promise<void> {
  if (!existsSync(srcDir)) throw new CliError(`expected build output ${srcDir}; build first or omit --skip-build`);
  const r = await deps.io.exec('bash', ['-c', 'tar "$@" -cf - -C "$SRC" . | gzip -n -9 > "$OUT"', 'tar', ...DETERMINISTIC_TAR], { cwd: deps.repoRoot, env: { SRC: srcDir, OUT: outFile } });
  if (r.code !== 0) throw new CliError(`archiving ${srcDir} failed`);
}

async function run(deps: Deps, cmd: string, args: string[]): Promise<string> {
  const r = await deps.io.exec(cmd, args, { cwd: deps.repoRoot });
  if (r.code !== 0) throw new CliError(`${cmd} ${args.join(' ')} failed`);
  return r.stdout;
}

export async function release(deps: Deps, version: string, opts: { skipBuild?: boolean } = {}): Promise<string> {
  if (!SEMVER.test(version)) throw new CliError('--version must be SemVer (X.Y.Z or X.Y.Z-rc.N)');
  const status = await deps.io.exec('git', ['status', '--porcelain'], { cwd: deps.repoRoot });
  if (status.stdout.trim()) throw new CliError('working tree is not clean; candidates are built from committed sources only');
  const commit = (await run(deps, 'git', ['rev-parse', 'HEAD'])).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new CliError('could not resolve HEAD commit');
  if (!opts.skipBuild) {
    await run(deps, 'pnpm', ['run', 'build:lambdas']);
    await run(deps, 'pnpm', ['--filter', '@acp/console', 'build']);
    await run(deps, 'pnpm', ['--filter', '@acp/infra-cdk', 'synth']);
  }
  const out = join(deps.repoRoot, 'dist', 'release', version);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const artifacts: ReleaseArtifact[] = [];

  const source = `agent-control-plane-${version}-source.tar.gz`;
  await run(deps, 'git', ['archive', '--format=tar.gz', `--prefix=agent-control-plane-${version}/`, '-o', join(out, source), commit]);
  artifacts.push(describeArtifact(out, source, 'source-archive'));

  await tarGz(deps, join(deps.repoRoot, 'dist', 'lambdas'), join(out, 'lambda-bundles.tar.gz'));
  artifacts.push(describeArtifact(out, 'lambda-bundles.tar.gz', 'lambda-bundle'));
  await tarGz(deps, join(deps.repoRoot, 'apps', 'console', 'dist'), join(out, 'console-bundle.tar.gz'));
  artifacts.push(describeArtifact(out, 'console-bundle.tar.gz', 'console-bundle'));

  const cdkOut = join(deps.repoRoot, 'infra', 'cdk', 'cdk.out');
  const templatesDir = join(deps.repoRoot, 'dist', 'release-templates');
  rmSync(templatesDir, { recursive: true, force: true });
  mkdirSync(templatesDir, { recursive: true });
  if (!existsSync(cdkOut)) throw new CliError('infra/cdk/cdk.out not found; run pnpm synth');
  for (const f of readdirSync(cdkOut).filter((x) => x.endsWith('.template.json'))) writeFileSync(join(templatesDir, f), readFileSync(join(cdkOut, f)));
  await tarGz(deps, templatesDir, join(out, 'cloudformation-templates.tar.gz'));
  artifacts.push(describeArtifact(out, 'cloudformation-templates.tar.gz', 'cloudformation-template'));

  const packed = (await run(deps, 'pnpm', ['--filter', '@acp/sdk-js', 'pack', '--pack-destination', out])).trim();
  const sdkFile = readdirSync(out).find((f) => f.endsWith('.tgz'));
  if (!sdkFile) throw new CliError(`SDK pack produced no tarball (${packed.slice(0, 200)})`);
  artifacts.push(describeArtifact(out, sdkFile, 'sdk-package'));

  const licences = await run(deps, 'pnpm', ['licenses', 'list', '--prod', '--json']);
  writeFileSync(join(out, 'dependency-licences.json'), licences.trim() + '\n');
  artifacts.push(describeArtifact(out, 'dependency-licences.json', 'dependency-licences'));
  const builtAt = deps.now().toISOString();
  const sbom = buildCycloneDx({ version, commit, timestamp: builtAt, components: componentsFromPnpmLicences(licences) });
  writeFileSync(join(out, 'sbom.cdx.json'), JSON.stringify(sbom, null, 2) + '\n');
  artifacts.push(describeArtifact(out, 'sbom.cdx.json', 'sbom'));

  const notes = [
    `# Agent Control Plane ${version} (candidate)`,
    '',
    `Source commit: \`${commit}\``,
    '',
    'This is a release candidate. It is not an official release until independently validated and promoted by the maintainers.',
    'Verify with `pnpm ac verify-release --dir <directory>` and `sha256sum -c SHA256SUMS`.',
    'CloudFormation templates are CDK synthesis output that reference CDK bootstrap assets; they are not portable quick-create templates.',
    'The SDK package contains TypeScript sources and is not published to npm.',
    '',
  ].join('\n');
  writeFileSync(join(out, 'RELEASE_NOTES.md'), notes);
  artifacts.push(describeArtifact(out, 'RELEASE_NOTES.md', 'release-notes'));

  const env = process.env;
  const inActions = env.GITHUB_ACTIONS === 'true';
  const pnpmVersion = (await deps.io.exec('pnpm', ['--version'], { cwd: deps.repoRoot })).stdout.trim() || null;
  const manifest: ReleaseManifestV1 = {
    schema: RELEASE_MANIFEST_SCHEMA,
    product: 'agent-control-plane',
    version,
    sourceCommit: commit,
    sourceRepository: env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}` : null,
    build: {
      builtAt,
      builder: inActions ? 'github-actions' : 'local',
      workflow: inActions ? (env.GITHUB_WORKFLOW_REF ?? env.GITHUB_WORKFLOW ?? null) : null,
      runId: inActions ? (env.GITHUB_RUN_ID ?? null) : null,
      runAttempt: inActions ? (env.GITHUB_RUN_ATTEMPT ?? null) : null,
      nodeVersion: deps.nodeVersion,
      pnpmVersion,
    },
    artifacts,
    schemaVersions: { configDocuments: 1, api: 'v1', releaseManifest: 1 },
    supported: { lambdaRuntime: 'nodejs24.x', nodeVersions: '>=22.13.0', testedRegions: [] },
    sbom: 'sbom.cdx.json',
    upgrade: { fromVersions: 'none (first release)', notes: 'No previous release exists; upgrade compatibility is untested.' },
    notes: ['testedRegions is empty until a real AWS validation is recorded for this candidate.'],
    provenance: inActions
      ? { method: 'github-artifact-attestation', verifyCommand: `gh attestation verify <artifact> --repo ${env.GITHUB_REPOSITORY ?? '<owner>/agent-control-plane'}` }
      : { method: 'none', verifyCommand: null },
  };
  writeManifest(out, manifest);
  const check = verifyReleaseDir(out, { commit, version });
  if (!check.ok) throw new CliError(`candidate failed self-verification: ${check.problems.join('; ')}`);
  deps.io.log(`Release candidate ${version} (${commit.slice(0, 12)}) written to ${out}`);
  deps.io.log(`manifest sha256: ${check.manifestSha256}`);
  return out;
}

export async function runRelease(deps: Deps, p: ParsedCommand): Promise<void> {
  await release(deps, requireOption(p, 'version', 'release version'), { skipBuild: Boolean(p.values['skip-build']) });
}

export async function runVerifyRelease(deps: Deps, p: ParsedCommand): Promise<boolean> {
  const dir = requireOption(p, 'dir', 'candidate directory');
  const r = verifyReleaseDir(dir, { commit: p.values['expect-commit'] as string | undefined, version: p.values['expect-version'] as string | undefined });
  if (r.ok) {
    deps.io.log(`OK: ${r.manifest!.artifacts.length} artifacts verified for ${r.manifest!.version} (${r.manifest!.sourceCommit})`);
    deps.io.log(`manifest sha256: ${r.manifestSha256}`);
    if (r.manifest!.provenance.verifyCommand) deps.io.log(`Provenance: ${r.manifest!.provenance.verifyCommand}`);
    else deps.io.log('Provenance: none (local build). A checksum is not a signature.');
  } else {
    for (const problem of r.problems) deps.io.warn(problem);
  }
  return r.ok;
}
