// SPDX-License-Identifier: Apache-2.0
// `pnpm ac doctor`: read-only. Reports stack status, ops health checks (config hashes,
// aggregates, ambiguous reservations, outbox, IAM controller). Never repairs anything.
import { STACKS, stackName } from '@acp/contracts';
import { requireRegion, type ParsedCommand } from './lib/args';
import { installationStacks, invokeOps, type AwsClients } from './lib/aws';
import type { Deps } from './lib/context';

export interface DoctorReport {
  ok: boolean;
  stacks: Array<{ name: string; status: string }>;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

export async function doctor(deps: Deps, aws: AwsClients, name: string): Promise<DoctorReport> {
  const stacks = await installationStacks(aws, name);
  const stackRows = STACKS.map((k) => ({ name: stackName(name, k), status: stacks[k]?.status ?? 'NOT_FOUND' }));
  const checks: DoctorReport['checks'] = stackRows.map((s) => ({ name: `stack ${s.name}`, ok: /_COMPLETE$/.test(s.status) && !/ROLLBACK|DELETE/.test(s.status), detail: s.status }));
  if (stackRows.every((s) => s.status !== 'NOT_FOUND')) {
    try {
      const r = await invokeOps<{ ok: boolean; checks: DoctorReport['checks'] }>(aws, name, { action: 'doctor' });
      checks.push(...(r.checks ?? []));
    } catch (e) {
      checks.push({ name: 'ops doctor', ok: false, detail: (e as Error).message });
    }
  }
  // Model usage is checked against Bedrock's invocation logs; without them unpermitted calls go unnoticed.
  if (aws.bedrock) {
    try {
      const { checkBedrockLogging } = await import('./bedrock-logging');
      const id = await (await import('./lib/aws')).callerIdentity(aws);
      const l = await checkBedrockLogging(aws, name, id.account);
      checks.push({ name: 'bedrock invocation logging', ok: l.ok, detail: l.ok ? l.detail : `${l.detail} (pnpm ac bedrock-logging --enable)` });
    } catch (e) {
      checks.push({ name: 'bedrock invocation logging', ok: false, detail: (e as Error).message });
    }
  }
  const report = { ok: checks.every((c) => c.ok), stacks: stackRows, checks };
  for (const c of checks) deps.io.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
  deps.io.log(report.ok ? '\nAll checks passed.' : '\nSome checks failed. Doctor never applies destructive fixes; see docs/operations.');
  return report;
}

export async function runDoctor(deps: Deps, p: ParsedCommand): Promise<boolean> {
  const region = requireRegion(p);
  return (await doctor(deps, deps.aws(region, p.common.profile), p.common.name)).ok;
}
