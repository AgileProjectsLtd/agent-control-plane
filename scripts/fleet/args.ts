// SPDX-License-Identifier: Apache-2.0
// `pnpm fleet` argument parsing and help.
import { parseArgs } from 'node:util';
import { INSTALLATION_NAME_PATTERN } from '@acp/contracts';
import { UsageError } from '../lib/args';
import { MAX_MINUTES } from './schedule';

export const FLEET_COMMANDS = ['account', 'up', 'start', 'status', 'report', 'stop', 'down', 'help'] as const;
export type FleetCommand = (typeof FLEET_COMMANDS)[number];

const OPTIONS = {
  profile: { type: 'string' },
  region: { type: 'string' },
  name: { type: 'string' },
  yes: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  email: { type: 'string' },
  'account-name': { type: 'string' },
  'admin-email': { type: 'string' },
  agents: { type: 'string' },
  model: { type: 'string' },
  'allow-cross-region': { type: 'boolean', default: false },
  'input-price-per-mtok': { type: 'string' },
  'output-price-per-mtok': { type: 'string' },
  'replace-logging': { type: 'boolean', default: false },
  minutes: { type: 'string' },
  wait: { type: 'boolean', default: false },
  'confirm-name': { type: 'string' },
} as const;

export interface FleetArgs {
  command: FleetCommand;
  name: string;
  profile?: string;
  region?: string;
  yes: boolean;
  email?: string;
  accountName?: string;
  adminEmail?: string;
  agents: number;
  model: string;
  allowCrossRegion: boolean;
  inputPriceMicroUsd?: number;
  outputPriceMicroUsd?: number;
  replaceLogging: boolean;
  minutes: number;
  wait: boolean;
  confirmName?: string;
}

const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$/;
const MODEL_RE = /^[A-Za-z0-9._:-]{1,200}$/;

/** USD per million tokens (decimal) → integer micro-USD per million tokens. */
export function usdToMicro(v: string, flag: string): number {
  if (!/^\d{1,6}(\.\d{1,6})?$/.test(v)) throw new UsageError(`--${flag} must be a USD amount per million tokens, e.g. 0.035`);
  const [w, f = ''] = v.split('.');
  return Number(w) * 1_000_000 + Number(f.padEnd(6, '0'));
}

function int(v: string | undefined, flag: string, def: number, min: number, max: number): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new UsageError(`--${flag} must be an integer from ${min} to ${max}`);
  return n;
}

export function parseFleetArgs(argv: string[]): FleetArgs {
  const first = argv[0];
  const command = (first && !first.startsWith('-') ? first : 'help') as FleetCommand;
  if (!(FLEET_COMMANDS as readonly string[]).includes(command)) throw new UsageError(`unknown command "${command}". Run "pnpm fleet help".`);
  let parsed;
  try {
    parsed = parseArgs({ args: first && !first.startsWith('-') ? argv.slice(1) : argv, options: OPTIONS, allowPositionals: false, strict: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const v = parsed.values as Record<string, string | boolean | undefined>;
  const name = (v.name as string | undefined) ?? 'fleet';
  if (!INSTALLATION_NAME_PATTERN.test(name)) throw new UsageError(`--name must match ${INSTALLATION_NAME_PATTERN}`);
  if (v.region !== undefined && !REGION_RE.test(v.region as string)) throw new UsageError(`--region "${String(v.region)}" is not a valid AWS Region code`);
  for (const k of ['email', 'admin-email']) if (v[k] !== undefined && !EMAIL_RE.test(v[k] as string)) throw new UsageError(`--${k} is not a valid email address`);
  if (v['account-name'] !== undefined && !/^[A-Za-z0-9 ._-]{1,50}$/.test(v['account-name'] as string)) throw new UsageError('--account-name must be 1-50 letters, digits, spaces, dots, dashes or underscores');
  const model = (v.model as string | undefined) ?? 'nova-micro';
  if (!MODEL_RE.test(model)) throw new UsageError('--model must be a preset (nova-micro, nova-lite, haiku-4.5) or a Bedrock model ID');
  const inP = v['input-price-per-mtok'] as string | undefined;
  const outP = v['output-price-per-mtok'] as string | undefined;
  if ((inP === undefined) !== (outP === undefined)) throw new UsageError('--input-price-per-mtok and --output-price-per-mtok must be given together');
  if (v['confirm-name'] !== undefined && v['confirm-name'] !== name) throw new UsageError('--confirm-name must exactly match --name');
  return {
    command,
    name,
    profile: v.profile as string | undefined,
    region: v.region as string | undefined,
    yes: v.yes === true,
    email: v.email as string | undefined,
    accountName: v['account-name'] as string | undefined,
    adminEmail: v['admin-email'] as string | undefined,
    agents: int(v.agents as string | undefined, 'agents', 20, 1, 50),
    model,
    allowCrossRegion: v['allow-cross-region'] === true,
    inputPriceMicroUsd: inP === undefined ? undefined : usdToMicro(inP, 'input-price-per-mtok'),
    outputPriceMicroUsd: outP === undefined ? undefined : usdToMicro(outP, 'output-price-per-mtok'),
    replaceLogging: v['replace-logging'] === true,
    minutes: int(v.minutes as string | undefined, 'minutes', MAX_MINUTES, 1, MAX_MINUTES),
    wait: v.wait === true,
    confirmName: v['confirm-name'] as string | undefined,
  } satisfies FleetArgs;
}

export const FLEET_HELP = `pnpm fleet: disposable Agent Control Plane fleet test (real Amazon Bedrock calls under ACP model permits)

Usage: pnpm fleet <command> [options]

Commands
  account  --email <e> --account-name <n>   Create a NEW member account in your AWS Organization (management
           account only). The account is NOT deleted by "down"; close it yourself afterwards.
  up       --region <r> --admin-email <e> [--agents 20] [--model nova-micro|nova-lite|haiku-4.5|<model-id>]
           [--allow-cross-region] [--input-price-per-mtok <usd> --output-price-per-mtok <usd>] [--replace-logging]
           Install ACP (with --automation-client), enable Bedrock invocation logging, configure a live model and
           budgets, create test users and deployer roles, release and deploy N agents. Resumable.
  start    [--minutes 10]   Schedule the agents (hard cap ${MAX_MINUTES} minutes) and start each once now.
  status   Time left, schedules present, quick counts from the agents' logs.
  report   [--wait]   Compare agent logs, ACP runs/permits/usage, breakers and Bedrock log reconciliation;
           writes .acp/fleet/<name>-report.{json,md}; PASS/FAIL. --wait polls until logs are reconciled (~20 min).
  stop     Delete the schedules and set reserved concurrency 0 on the fleet functions (kill switch).
  down     [--yes --confirm-name <name>]   Stop, destroy the fleet stack, delete fleet IAM roles, uninstall ACP
           with --purge, delete the retained Cognito user pool and this installation's Bedrock logging setting.

Common options: --profile <aws-profile> --region <region> --name <installation> (default fleet) --yes
State: .acp/fleet/<name>.json (mode 0600; contains test-user passwords and TOTP secrets).`;
