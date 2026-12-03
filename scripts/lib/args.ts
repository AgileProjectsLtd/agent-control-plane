// SPDX-License-Identifier: Apache-2.0
import { parseArgs } from 'node:util';
import { INSTALLATION_NAME_PATTERN } from '@acp/contracts';

export const COMMANDS = ['install', 'upgrade', 'doctor', 'bedrock-logging', 'backup', 'restore', 'uninstall', 'export', 'import', 'validate', 'release', 'verify-release', 'version', 'help'] as const;
export type Command = (typeof COMMANDS)[number];

export interface CommonOptions {
  profile?: string;
  region?: string;
  name: string;
  yes: boolean;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

const OPTIONS = {
  profile: { type: 'string' },
  region: { type: 'string' },
  name: { type: 'string' },
  'admin-email': { type: 'string' },
  yes: { type: 'boolean', default: false },
  bootstrap: { type: 'boolean', default: false },
  'skip-build': { type: 'boolean', default: false },
  'dry-run': { type: 'boolean', default: false },
  'stage-label': { type: 'string' },
  'log-retention-days': { type: 'string' },
  domain: { type: 'string' },
  'certificate-arn': { type: 'string' },
  'kms-key-arn': { type: 'string' },
  'user-pool-id': { type: 'string' },
  version: { type: 'string' },
  'skip-backup': { type: 'boolean', default: false },
  'backup-dir': { type: 'string' },
  'allow-downgrade': { type: 'boolean', default: false },
  out: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  force: { type: 'boolean', default: false },
  purge: { type: 'boolean', default: false },
  activate: { type: 'boolean', default: false },
  tag: { type: 'string', multiple: true },
  'confirm-name': { type: 'string' },
  dir: { type: 'string' },
  'expect-commit': { type: 'string' },
  'expect-version': { type: 'string' },
  enable: { type: 'boolean', default: false },
  'automation-client': { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

export interface ParsedCommand {
  command: Command;
  positionals: string[];
  values: Record<string, string | boolean | string[] | undefined>;
  common: CommonOptions;
}

export const TAG_RE = /^[A-Za-z0-9:_.-]{1,64}=[A-Za-z0-9:_./=+@ -]{0,128}$/;

/** Parses repeatable --tag key=value options into a map (later values win). */
export function tagsFrom(p: ParsedCommand): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of (p.values.tag as string[] | undefined) ?? []) {
    const i = t.indexOf('=');
    out[t.slice(0, i)] = t.slice(i + 1);
  }
  return out;
}

export const DEFAULT_INSTALLATION_NAME = 'agent-control-plane';
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$/;

export function parseCommand(argv: string[]): ParsedCommand {
  const first = argv[0];
  const command = (first && !first.startsWith('-') ? first : 'help') as Command;
  if (!(COMMANDS as readonly string[]).includes(command)) throw new UsageError(`unknown command "${command}". Run "pnpm ac help".`);
  const rest = first && !first.startsWith('-') ? argv.slice(1) : argv;
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const v = parsed.values as Record<string, string | boolean | string[] | undefined>;
  const name = (v.name as string | undefined) ?? DEFAULT_INSTALLATION_NAME;
  if (!INSTALLATION_NAME_PATTERN.test(name)) throw new UsageError(`--name must match ${INSTALLATION_NAME_PATTERN} (lowercase, 2-21 characters)`);
  if (v.region !== undefined && !REGION_RE.test(v.region as string)) throw new UsageError(`--region "${String(v.region)}" is not a valid AWS region code`);
  if (v['admin-email'] !== undefined && !EMAIL_RE.test(v['admin-email'] as string)) throw new UsageError('--admin-email is not a valid email address');
  if (v.version !== undefined && command !== 'release' && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v.version as string)) throw new UsageError('--version must be a semantic version X.Y.Z');
  if (v['log-retention-days'] !== undefined && ![7, 14, 30, 60, 90, 180, 365].includes(Number(v['log-retention-days']))) throw new UsageError('--log-retention-days must be one of 7, 14, 30, 60, 90, 180, 365');
  if (v['stage-label'] !== undefined && !['dev', 'uat', 'prod'].includes(v['stage-label'] as string)) throw new UsageError('--stage-label must be dev, uat or prod');
  if (v['certificate-arn'] !== undefined && !/^arn:aws[a-z-]*:acm:us-east-1:\d{12}:certificate\/[0-9a-f-]{36}$/.test(v['certificate-arn'] as string)) {
    throw new UsageError('--certificate-arn must be an ACM certificate in us-east-1 (required by CloudFront)');
  }
  for (const t of (v.tag as string[] | undefined) ?? []) {
    if (!TAG_RE.test(t)) throw new UsageError(`--tag "${t}" must be key=value (key: letters, digits, : _ . - up to 64; value up to 128 safe characters)`);
  }
  if (v['confirm-name'] !== undefined && v['confirm-name'] !== name) throw new UsageError('--confirm-name must exactly match --name');
  return { command, positionals: parsed.positionals, values: v, common: { profile: v.profile as string | undefined, region: v.region as string | undefined, name, yes: v.yes === true } };
}

export function requireOption(p: ParsedCommand, key: string, why: string): string {
  const v = p.values[key];
  if (typeof v !== 'string' || v.length === 0) throw new UsageError(`--${key} is required: ${why}`);
  return v;
}

export function requireRegion(p: ParsedCommand): string {
  return requireOption(p, 'region', 'choose the AWS region explicitly (no default; verify model availability there)');
}

export const HELP = `Agent Control Plane operator CLI

Usage: pnpm ac <command> [options]

Commands
  install     Preflight, confirm, deploy the foundation/application/console stacks, seed defaults,
              invite the first administrator and run smoke checks.
              Required: --region, --admin-email. Optional: --profile, --name, --bootstrap, --yes,
              --stage-label, --log-retention-days, --domain, --certificate-arn, --kms-key-arn,
              --user-pool-id, --skip-build, --dry-run, --tag key=value (repeatable; applied to all stacks),
              --automation-client (test installations only: an app client for scripted test users)
  upgrade     Show the change plan, back up, deploy a new release, seed missing defaults, check health.
              Required: --version X.Y.Z, --region. Optional: --skip-backup, --backup-dir, --allow-downgrade
  doctor      Read-only health check (stacks, configuration hashes, IAM drift summary, queues, Bedrock logging).
  bedrock-logging  Show the region's Amazon Bedrock model invocation logging; with --enable (after confirmation)
              point it at this installation's log bucket with metadata only (no prompts or responses).
              Account-wide setting: replaces any existing logging configuration in the region.
  backup      Export configuration Markdown, table items and configuration objects to --out <dir>.
  restore     Restore a backup (--from <dir>) into an installation (--to <name>); empty tables only unless --force.
  uninstall   Remove stacks. Retains tables, configuration/audit bucket and keys unless --purge (double confirmation).
              Non-interactive: --yes --confirm-name <name> (also required with --purge).
  export      Export active configuration Markdown to --out <dir>.
  import      Validate and upload Markdown documents from <dir> as draft revisions (--activate to activate).
  validate    Offline validation of a Markdown configuration directory (default: config/defaults).
  release     Build a release CANDIDATE from a clean tree (bundles, templates, SBOM, manifest); never publishes.
  verify-release  Verify a candidate directory against release-manifest.json (--dir, --expect-commit, --expect-version).
  version     Print the CLI version.

Common options: --profile <aws-profile> --region <region> --name <installation> (default ${DEFAULT_INSTALLATION_NAME}) --yes

Agent Control Plane controls agents; it never runs them. This CLI never creates long-lived access keys,
never accepts model terms and never modifies DNS.`;
