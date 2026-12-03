// SPDX-License-Identifier: Apache-2.0
// Builds the deployment package: esbuild bundle → deterministic zip → SHA-256 digest.
// The hex digest is what you register as the release `artifactDigest`; Lambda reports
// the base64 form of the same hash as CodeSha256.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { deterministicZip } from './zip';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export async function buildArtifact(outDir = join(root, 'dist')): Promise<{ zipPath: string; digestHex: string; codeSha256: string }> {
  const result = await build({
    entryPoints: [join(root, 'src/handler.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    write: false,
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    // Provided by the Lambda Node.js runtime. The Bedrock runtime client is bundled at the pinned version so
    // Converse `requestMetadata` (which ACP uses to match calls to permits) is always sent.
    external: ['@aws-sdk/client-dynamodb', '@aws-sdk/credential-provider-node'],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    // Keep output path-independent so builds are reproducible across machines.
    absWorkingDir: root,
  });
  const code = Buffer.from(result.outputFiles[0]!.contents);
  const zip = deterministicZip([{ name: 'index.mjs', data: code }]);
  mkdirSync(outDir, { recursive: true });
  const zipPath = join(outDir, 'invoice-review-agent.zip');
  writeFileSync(zipPath, zip);
  const digestHex = createHash('sha256').update(zip).digest('hex');
  const codeSha256 = createHash('sha256').update(zip).digest('base64');
  writeFileSync(join(outDir, 'artifact.json'), JSON.stringify({ file: 'invoice-review-agent.zip', artifactDigest: digestHex, codeSha256 }, null, 2) + '\n');
  return { zipPath, digestHex, codeSha256 };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = await buildArtifact();
  console.log(`artifact: ${r.zipPath}\nartifactDigest (hex, register with ACP): ${r.digestHex}\nexpected Lambda CodeSha256 (base64): ${r.codeSha256}`);
}
