// SPDX-License-Identifier: Apache-2.0
// Bundles every ACP Lambda with esbuild into dist/lambdas/<name>/index.mjs.
// Dependencies (including the AWS SDK) are bundled at pinned lockfile versions for
// reproducibility; output is not minified so it can be audited.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigDirectory } from '@acp/config';
import { DEMO_LAMBDA_ENTRIES, LAMBDA_ENTRIES } from '../infra/cdk/lib/lambda-entries';
import { loadDemoContent } from '@acp/demo';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = join(root, 'dist', 'lambdas');

export function bundledDefaults(): { documents: Array<{ docId: string; markdown: string }> } {
  const loaded = loadConfigDirectory(join(root, 'config', 'defaults'));
  if (loaded.errors.length) throw new Error(`invalid default configuration: ${JSON.stringify(loaded.errors)}`);
  return { documents: [...loaded.documents.values()].map((d) => ({ docId: d.docId, markdown: loaded.sources.get(d.docId)! })).sort((a, b) => a.docId.localeCompare(b.docId)) };
}

async function main() {
  const only = process.argv.slice(2);
  rmSync(outRoot, { recursive: true, force: true });
  const manifest: Record<string, { sha256: string; bytes: number }> = {};
  const defaults = JSON.stringify(bundledDefaults(), null, 2);
  // Demo content (config/demo) is validated and embedded only into the demo bundle.
  const demoContent = JSON.stringify(loadDemoContent(join(root, 'config', 'demo')));
  for (const e of [...LAMBDA_ENTRIES, ...DEMO_LAMBDA_ENTRIES]) {
    if (only.length && !only.includes(e.name)) continue;
    const outdir = join(outRoot, e.name);
    mkdirSync(outdir, { recursive: true });
    await build({
      entryPoints: [join(root, e.entry)],
      outfile: join(outdir, 'index.mjs'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      sourcemap: 'linked',
      minify: false,
      legalComments: 'eof',
      logLevel: 'warning',
      banner: { js: "import { createRequire as __acpCreateRequire } from 'node:module';\nconst require = __acpCreateRequire(import.meta.url);" },
    });
    if (e.embedDefaults) writeFileSync(join(outdir, 'defaults.json'), defaults);
    if ('embedDemoContent' in e && e.embedDemoContent) writeFileSync(join(outdir, 'demo-content.json'), demoContent);
    const code = readFileSync(join(outdir, 'index.mjs'));
    manifest[e.name] = { sha256: createHash('sha256').update(code).digest('hex'), bytes: code.length };
    console.log(`built ${e.name} (${Math.round(code.length / 1024)} KiB)`);
  }
  writeFileSync(join(outRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
