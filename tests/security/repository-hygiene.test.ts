// SPDX-License-Identifier: Apache-2.0
// Migration and supply-chain hygiene tests for the public repository.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { REPO_ROOT } from '../../scripts/local/harness';

const wfDir = join(REPO_ROOT, '.github/workflows');
const workflows = readdirSync(wfDir).filter((f) => f.endsWith('.yml')).map((f) => ({ file: f, text: readFileSync(join(wfDir, f), 'utf8'), doc: parse(readFileSync(join(wfDir, f), 'utf8')) as any }));
// YAML 1.1 parsers may read the `on:` key as boolean true.
const triggers = (doc: any): Record<string, unknown> => doc.on ?? doc['true'] ?? {};
// The repository as it stands in the working tree: tracked files that still exist, and new files not yet added
// (ignored files excluded). A file deleted but not yet staged is no longer part of it; a new one already is.
const tracked = execFileSync('git', ['-C', REPO_ROOT, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
  .filter((f, i, all) => all.indexOf(f) === i && existsSync(join(REPO_ROOT, f)));

describe('public GitHub workflows', () => {
  it('never use pull_request_target and default to a read-only token', () => {
    for (const w of workflows) {
      expect(Object.keys(triggers(w.doc)), w.file).not.toContain('pull_request_target');
      expect(w.doc.permissions, w.file).toEqual({ contents: 'read' });
    }
  });
  it('pin every third-party action to a full commit SHA', () => {
    for (const w of workflows) for (const m of w.text.matchAll(/uses:\s*([^\s#]+)/g)) expect(m[1], `${w.file}: ${m[1]}`).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
  });
  it('pull-request workflows have no cloud credentials, secrets or write permissions', () => {
    for (const w of workflows.filter((x) => 'pull_request' in triggers(x.doc))) {
      expect(w.text, w.file).not.toMatch(/\$\{\{\s*secrets\.|aws-actions\/configure-aws-credentials|id-token:\s*write|contents:\s*write/);
      for (const job of Object.values<any>(w.doc.jobs)) expect(job.permissions ?? { contents: 'read' }, w.file).toEqual({ contents: 'read' });
    }
  });
  it('workflows holding publishing permissions (OIDC, pages, code scanning) never run on pull requests', () => {
    for (const w of workflows.filter((x) => /id-token:\s*write|pages:\s*write|security-events:\s*write/.test(x.text))) {
      expect(Object.keys(triggers(w.doc)), w.file).not.toContain('pull_request');
    }
  });
  it('never interpolate workflow inputs directly inside run scripts', () => {
    for (const w of workflows) for (const job of Object.values<any>(w.doc.jobs)) for (const step of job.steps ?? []) {
      if (typeof step.run === 'string') expect(step.run, `${w.file}: ${step.name ?? step.run}`).not.toMatch(/\$\{\{\s*(inputs|github\.event)\./);
    }
  });
  it('do not publish releases or deploy anything (publication lives in the private release process)', () => {
    for (const w of workflows) expect(w.text, w.file).not.toMatch(/gh release create|cdk deploy|aws s3 (cp|sync)|contents:\s*write/);
  });
});

describe('public/private separation', () => {
  it('contains no references to the private operations repository or local migration paths', () => {
    const offenders = tracked.filter((f) => !f.endsWith('repository-hygiene.test.ts') && !/\.(png|ico)$/.test(f)).filter((f) => /agent-control-plane-ops|acp-migration-snapshot|\/home\/user\//.test(readFileSync(join(REPO_ROOT, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
  it('contains no marketing website source (lives in the private operations repository)', () => {
    expect(existsSync(join(REPO_ROOT, 'apps/website'))).toBe(false);
    expect(tracked.some((f) => f.startsWith('apps/website/'))).toBe(false);
  });
  it('does not depend on private or unpublished registries', () => {
    const lock = readFileSync(join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8');
    const urls = [...lock.matchAll(/tarball:\s*(\S+)/g)].map((m) => m[1]);
    expect(urls.filter((u) => !u!.startsWith('https://registry.npmjs.org/'))).toEqual([]);
    expect(existsSync(join(REPO_ROOT, '.npmrc')) ? readFileSync(join(REPO_ROOT, '.npmrc'), 'utf8') : '').not.toMatch(/registry=|_authToken/);
  });
  it('tracks no binary files other than the brand images and their console copies', () => {
    const binary = tracked.filter((f) => existsSync(join(REPO_ROOT, f)) && readFileSync(join(REPO_ROOT, f)).subarray(0, 8000).includes(0));
    expect(binary.filter((f) => !/^(brand|apps\/console\/public)\/.+\.(png|ico)$/.test(f))).toEqual([]);
  });
  it('never tracks environment files, credentials or CDK context with account data', () => {
    expect(tracked.filter((f) => /(^|\/)\.env($|\.)(?!example)|credentials|\.pem$|\.key$|cdk\.context\.json$/.test(f))).toEqual([]);
  });
});

describe('ACP remains a control plane, not a runner', () => {
  it('packages and services do not spawn processes, evaluate code or start work on anyone’s behalf', () => {
    const src = tracked.filter((f) => /^(packages|services)\/[^/]+\/src\/.*\.tsx?$/.test(f));
    expect(src.length).toBeGreaterThan(40);
    for (const pkg of ['core', 'config', 'contracts', 'metrics', 'aws-adapters', 'example']) expect(src.some((f) => f.startsWith(`packages/${pkg}/src/`)), pkg).toBe(true);
    const offenders = src.filter((f) => /child_process|new Function\(|\beval\(|vm\.runIn|worker_threads|StartExecution|RunTask|CreateFunction/.test(readFileSync(join(REPO_ROOT, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
