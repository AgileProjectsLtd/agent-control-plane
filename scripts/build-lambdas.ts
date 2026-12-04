// SPDX-License-Identifier: Apache-2.0
// Bundles every ACP Lambda with esbuild into dist/lambdas/<name>/index.mjs.
// Dependencies (including the AWS SDK) are bundled at pinned lockfile versions for
// reproducibility; output is not minified so it can be audited.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_LAMBDA_ENTRIES, LAMBDA_ENTRIES } from '../infra/cdk/lib/lambda-entries';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = join(root, 'dist', 'lambdas');

async function main() {
  const only = process.argv.slice(2);
  rmSync(outRoot, { recursive: true, force: true });
  const manifest: Record<string, { sha256: string; bytes: number }> = {};
  const wanted = [...LAMBDA_ENTRIES, ...DEMO_LAMBDA_ENTRIES].filter((e) => !only.length || only.includes(e.name));
  // Demo content (config/demo) is validated and embedded only into the demo bundle; the demo package is not even
  // loaded when only the product's own functions are built (`tsx scripts/build-lambdas.ts api ops housekeeping`).
  const demoContent = wanted.some((e) => 'embedDemoContent' in e) ? JSON.stringify((await import('@acp/demo')).loadDemoContent(join(root, 'config', 'demo'))) : '';
  for (const e of wanted) {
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
