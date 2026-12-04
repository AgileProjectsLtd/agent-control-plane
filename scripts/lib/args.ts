// SPDX-License-Identifier: Apache-2.0
import { parseArgs } from 'node:util';
import { INSTALLATION_NAME_PATTERN } from '@acp/contracts';

export const COMMANDS = ['export', 'import', 'validate', 'release', 'verify-release', 'version', 'help'] as const;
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
  version: { type: 'string' },
  out: { type: 'string' },
  activate: { type: 'boolean', default: false },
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

export const DEFAULT_INSTALLATION_NAME = 'agent-control-plane';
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

export const HELP = `Agent Control Plane operator CLI

Usage: pnpm ac <command> [options]

Commands
  export      Export active configuration Markdown to --out <dir>.
  import      Validate and upload Markdown documents from <dir> as draft revisions (--activate to activate).
  validate    Offline validation of a Markdown configuration directory (default: config/defaults).
  release     Build a release CANDIDATE from a clean tree (bundles, templates, SBOM, manifest); never publishes.
  verify-release  Verify a candidate directory against release-manifest.json (--dir, --expect-commit, --expect-version).
  version     Print the CLI version.

Common options: --profile <aws-profile> --region <region> --name <installation> (default ${DEFAULT_INSTALLATION_NAME}) --yes

This CLI never creates long-lived access keys and never modifies DNS.`;
