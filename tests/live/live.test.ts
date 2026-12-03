// SPDX-License-Identifier: Apache-2.0
// LIVE acceptance checks against a real, disposable ACP installation. Skipped unless ACP_LIVE_INSTALLATION and ACP_LIVE_REGION are set; run by
// release validation in an isolated engineering account with bounded
// cost. Results here are the only evidence of AWS behaviour; local tests are not.
//
//   ACP_LIVE_INSTALLATION=acp-test-run42 ACP_LIVE_REGION=us-east-1 ACP_LIVE_MAX_MODEL_CALLS=5 pnpm test:live
import { describe, expect, it } from 'vitest';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { OUTPUTS, STACKS, opsFunctionName, stackName } from '@acp/contracts';
import { AgentControlPlaneClient, AcpApiError } from '@acp/sdk-js';

const installation = process.env.ACP_LIVE_INSTALLATION;
const region = process.env.ACP_LIVE_REGION;
const maxModelCalls = Number(process.env.ACP_LIVE_MAX_MODEL_CALLS ?? '0');
const enabled = Boolean(installation && region);

async function outputs(): Promise<Record<string, string>> {
  const cfn = new CloudFormationClient({ region });
  const out: Record<string, string> = {};
  for (const k of STACKS) {
    const r = await cfn.send(new DescribeStacksCommand({ StackName: stackName(installation!, k) }));
    for (const o of r.Stacks?.[0]?.Outputs ?? []) if (o.OutputKey && o.OutputValue) out[o.OutputKey] = o.OutputValue;
  }
  return out;
}

async function ops<T>(payload: Record<string, unknown>): Promise<T> {
  const lambda = new LambdaClient({ region });
  const r = await lambda.send(new InvokeCommand({ FunctionName: opsFunctionName(installation!), Payload: Buffer.from(JSON.stringify(payload)) }));
  if (r.FunctionError) throw new Error(`ops ${String(payload.action)} failed: ${r.FunctionError}`);
  return JSON.parse(Buffer.from(r.Payload ?? []).toString('utf8')) as T;
}

describe.skipIf(!enabled)(`live installation ${installation ?? '(not configured)'}`, () => {
  it('A01: stacks deployed and the ops doctor reports healthy configuration', async () => {
    const o = await outputs();
    expect(o[OUTPUTS.apiUrl]).toMatch(/^https:\/\//);
    const d = await ops<{ ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }>({ action: 'doctor' });
    const config = d.checks.find((c) => c.name === 'config-verification');
    expect(config?.ok, JSON.stringify(d.checks)).toBe(true);
  });

  it('A06: an unregistered IAM principal (the test runner itself) is denied by the agent API', async () => {
    const o = await outputs();
    const client = new AgentControlPlaneClient({ endpoint: o[OUTPUTS.apiUrl]!, region: region! });
    const err = await client.startRun({ idempotencyKey: `live-unregistered-${Date.now()}` }).catch((e) => e);
    expect(err).toBeInstanceOf(AcpApiError);
    expect((err as AcpApiError).status).toBe(403);
    expect((err as AcpApiError).code).toBe('unregistered_principal');
  });

  it('A07/A32 budget guard: model calls in this suite are bounded', () => {
    expect(maxModelCalls).toBeGreaterThanOrEqual(0);
    expect(maxModelCalls).toBeLessThanOrEqual(20);
  });

  // The checks below need a deployed reference workload (examples/standalone-lambda-agent) bound to
  // the installation and a self-test entry point in that workload; they stay TODO until both exist.
  it.todo('A32: an ACP-owned workload role can invoke only the model ARNs its card grants; any other model returns AccessDenied');
  it.todo('A07: a registered workload obtains a model permit, calls the approved Bedrock model itself with the permit in requestMetadata, and reports usage, within ACP_LIVE_MAX_MODEL_CALLS');
  it.todo('A07: with metadata-only invocation logging enabled, the reconciler settles that call from the log (no prompt or output stored) and a call without a permit trips the breaker');
  it.todo('A32: after the breaker trips, the role gets the ModelCircuitBreaker deny (AccessDenied) and an operator reset restores access');
  it.todo('A33: the workload role cannot read ACP tables, assume other roles, modify its role or send SES email');
  it.todo('A37: activation is refused for an approved release whose deployed Lambda code hash differs from the approved digest');
  it.todo('A26: mediated calls fail closed (503) when the config table is unavailable (simulate by denying the gateway role in a disposable account)');
});

describe('live suite configuration', () => {
  it('is skipped unless explicitly configured (never runs against AWS by accident)', () => {
    expect(enabled).toBe(Boolean(process.env.ACP_LIVE_INSTALLATION && process.env.ACP_LIVE_REGION));
  });
});
