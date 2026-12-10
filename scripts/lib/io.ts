// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { readFileSync } from 'node:fs';

export interface Io {
  log(msg?: string): void;
  warn(msg: string): void;
  /** Free-text prompt. Returns '' when stdin is not interactive. */
  ask(question: string): Promise<string>;
  exec(cmd: string, args: string[], opts?: { cwd?: string; env?: Record<string, string> }): Promise<{ code: number; stdout: string }>;
}

export const consoleIo: Io = {
  log: (m = '') => console.log(m),
  warn: (m) => console.warn(`WARNING: ${m}`),
  async ask(q) {
    if (!process.stdin.isTTY) return '';
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return (await rl.question(q)).trim();
    } finally {
      rl.close();
    }
  },
  exec(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ['inherit', 'pipe', 'inherit'] });
      let stdout = '';
      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString();
        process.stdout.write(d);
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code: code ?? 1, stdout }));
    });
  },
};

export async function confirm(io: Io, question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  const a = (await io.ask(`${question} [y/N] `)).toLowerCase();
  return a === 'y' || a === 'yes';
}

/** Requires the person to type an exact phrase (destructive operations; never bypassed by --yes). */
export async function confirmTyped(io: Io, prompt: string, expected: string): Promise<boolean> {
  return (await io.ask(`${prompt}\nType "${expected}" to continue: `)) === expected;
}

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export const sha256File = (path: string) => sha256(readFileSync(path));

export class CliError extends Error {
  constructor(message: string, readonly exitCode = 1) {
    super(message);
    this.name = 'CliError';
  }
}

/**
 * Turns an AWS credential-chain failure into a hint about signing in. Returns true when `e` was one
 * (the caller exits 1); false for any other error, which the caller should rethrow.
 */
export function warnIfCredentialError(io: Io, e: unknown): boolean {
  const name = (e as Error)?.name ?? 'Error';
  if (!/CredentialsProviderError|ExpiredToken|UnrecognizedClient|InvalidClientTokenId|SignatureDoesNotMatch/i.test(name + String((e as Error)?.message))) return false;
  io.warn(`Your AWS sign-in is missing, invalid or has expired (${name}). In AWS CloudShell, open a new session. On your own computer, run "aws sso login --profile <profile>" and pass --profile.`);
  return true;
}
