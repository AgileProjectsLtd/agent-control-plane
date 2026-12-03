// SPDX-License-Identifier: Apache-2.0
// CI helper for the ACP deployment API. Runs under the GitHub OIDC-assumed deployer role
// (credentials from the default provider chain). Exits non-zero on any mismatch.
//
//   npx tsx acp-deploy.ts verify      --agent invoice-review --version 1.0.0 --artifact dist/agent.zip --stage production
//   npx tsx acp-deploy.ts evaluations --agent invoice-review --version 1.0.0 --file eval-results.json
//   npx tsx acp-deploy.ts evidence    --agent invoice-review --version 1.0.0 --function-arn arn:... --function-version 7 --code-sha256 <base64>
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AgentControlPlaneDeployClient } from '@acp/sdk-js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: 'string' },
    version: { type: 'string' },
    artifact: { type: 'string' },
    stage: { type: 'string' },
    file: { type: 'string' },
    'function-arn': { type: 'string' },
    'function-version': { type: 'string' },
    'code-sha256': { type: 'string' },
  },
});
const need = (k: keyof typeof values) => {
  const v = values[k];
  if (typeof v !== 'string' || !v) throw new Error(`--${k} is required`);
  return v;
};

async function main() {
  const client = new AgentControlPlaneDeployClient({ endpoint: process.env.ACP_ENDPOINT!, region: process.env.AWS_REGION! });
  const agent = need('agent');
  const version = need('version');
  switch (positionals[0]) {
    case 'verify': {
      const stage = need('stage');
      if (stage !== 'sandbox' && stage !== 'production') throw new Error('--stage must be sandbox or production');
      const m = await client.verifyArtifact(agent, version, readFileSync(need('artifact')), stage);
      console.log(`artifact matches approved manifest ${m.manifestHash} (release ${m.releaseId}, target role ${m.targetRoleArn ?? 'n/a'})`);
      if (process.env.GITHUB_OUTPUT) {
        const { appendFileSync } = await import('node:fs');
        appendFileSync(process.env.GITHUB_OUTPUT, `target-role-arn=${m.targetRoleArn ?? ''}\nmanifest-hash=${m.manifestHash}\n`);
      }
      break;
    }
    case 'evaluations': {
      const r = await client.submitEvaluations(agent, version, JSON.parse(readFileSync(need('file'), 'utf8')));
      console.log(JSON.stringify(r));
      if (r.accepted !== true) {
        console.error('evaluation not accepted: the release cannot be submitted');
        process.exit(2);
      }
      break;
    }
    case 'evidence': {
      const r = await client.submitDeploymentEvidence(agent, version, { functionArn: need('function-arn'), functionVersion: need('function-version'), codeSha256: need('code-sha256') });
      console.log(JSON.stringify(r));
      if (!r.verified) process.exit(3);
      break;
    }
    default:
      throw new Error('command must be verify, evaluations or evidence');
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? `${e.name}: ${e.message}` : e);
  process.exit(1);
});
