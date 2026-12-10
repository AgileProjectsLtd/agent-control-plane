// SPDX-License-Identifier: Apache-2.0
import { parseArgs } from 'node:util';
import { INSTALLATION_NAME_PATTERN } from '@acp/contracts';

export const COMMANDS = ['install', 'upgrade', 'uninstall', 'admin', 'status', 'validate', 'release', 'verify-release', 'version', 'help'] as const;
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
  yes: { type: 'boolean', default: false },
  'skip-build': { type: 'boolean', default: false },
  'admin-email': { type: 'string' },
  email: { type: 'string' },
  domain: { type: 'string' },
  'certificate-arn': { type: 'string' },
  'ses-from-email': { type: 'string' },
  'ses-region': { type: 'string' },
  mfa: { type: 'string' },
  'log-retention-days': { type: 'string' },
  'agent-control': { type: 'string' },
  'agent-regions': { type: 'string' },
  'agent-tag': { type: 'string' },
  bootstrap: { type: 'boolean', default: false },
  'dry-run': { type: 'boolean', default: false },
  'delete-data': { type: 'boolean', default: false },
  'confirm-name': { type: 'string' },
  version: { type: 'string' },
  dir: { type: 'string' },
  'expect-commit': { type: 'string' },
  'expect-version': { type: 'string' },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

export interface ParsedCommand {
  command: Command;
  positionals: string[];
  values: Record<string, string | boolean | string[] | undefined>;
  common: CommonOptions;
}

/** The same default as the CDK app, so that stacks are `acp-foundation`, `acp-console` and `acp-application`. */
export const DEFAULT_INSTALLATION_NAME = 'acp';
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;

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
  if (v.version !== undefined && command !== 'release' && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v.version as string)) throw new UsageError('--version must be a semantic version X.Y.Z');
  return { command, positionals: parsed.positionals, values: v, common: { profile: v.profile as string | undefined, region: v.region as string | undefined, name, yes: v.yes === true } };
}

export function requireOption(p: ParsedCommand, key: string, why: string): string {
  const v = p.values[key];
  if (typeof v !== 'string' || v.length === 0) throw new UsageError(`--${key} is required: ${why}`);
  return v;
}

export function requireRegion(p: ParsedCommand): string {
  return requireOption(p, 'region', 'choose the AWS region explicitly (no default)');
}

export const HELP = `Agent Control Plane CLI

Usage: pnpm ac <command> [options]

Install and look after Agent Control Plane in your own AWS account. These commands use your AWS sign-in
(--profile, or the credentials AWS CloudShell already has) and the region given by --region
(default: the AWS_REGION of your shell, which CloudShell sets).

  install         Create or update the installation, then give the first administrator an account.
                  Options: --admin-email <address> (asked for if left out)
                           [--name acp] [--region <region>] [--profile <name>]
                           [--domain <name> --certificate-arn <arn>]   your own address for the console
                           [--ses-from-email <address> [--ses-region <region>]]   send email through Amazon SES
                           [--mfa optional|required] [--log-retention-days <n>]
                           [--agent-control full|read-only|off]   AI agents in this AWS account: find them, read
                                          their usage and switch them off and on (full, the default); find and
                                          read only; or nothing at all
                           [--agent-regions <region,region>]      where to look for them (default: --region)
                           [--agent-tag <key=value>]              switch only agents that carry this tag
                           [--bootstrap]  prepare the account for CDK if it has not been (asks otherwise)
                           [--dry-run]    show the plan and stop    [--yes]  do not ask
  upgrade         Deploy the version in this checkout to an existing installation, keeping the choices made at
                  install (pass an option again to change it). There is no data migration.
  uninstall       Remove the installation. Your data (tables, documents, sign-in accounts) is kept unless you
                  add --delete-data, which asks again before erasing it for good.
  admin           Give someone an administrator account from the AWS account: --email <address>. Use it when
                  the temporary password has lapsed or no administrator is left.
  status          Show whether the installation is deployed, its console address and version.

For maintainers; these call nothing in AWS
  validate [dir]  Check a directory of content files without contacting anything (default: config/example):
                  organisation, limits, rules, use-case cards and, for demo content, its people and seed plan.
  release         Build a release CANDIDATE from a clean tree (bundles, templates, SBOM, manifest); never publishes.
                  Options: --version X.Y.Z [--skip-build]
  verify-release  Verify a candidate directory against release-manifest.json.
                  Options: --dir <path> [--expect-commit <sha>] [--expect-version X.Y.Z]
  version         Print the CLI version.

This CLI never creates long-lived access keys, never modifies DNS and sends nothing to the maintainers.`;
