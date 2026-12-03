// SPDX-License-Identifier: Apache-2.0
// RFC 6238 TOTP (HMAC-SHA1, 30-second steps, 6 digits) for the fleet test users' Cognito MFA. Secrets are the
// base32 strings Cognito returns from AssociateSoftwareToken and live only in the fleet state file.
import { createHmac } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/u, '').replace(/\s+/gu, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid base32 secret');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** HOTP (RFC 4226) for a raw key; `digits` 6-8; `algorithm` sha1 (Cognito), sha256 or sha512 (RFC 6238 vectors). */
export function hotp(key: Buffer, counter: number, digits = 6, algorithm: 'sha1' | 'sha256' | 'sha512' = 'sha1'): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(algorithm, key).update(msg).digest();
  const offset = h[h.length - 1]! & 0x0f;
  const bin = ((h[offset]! & 0x7f) << 24) | (h[offset + 1]! << 16) | (h[offset + 2]! << 8) | h[offset + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const totpStep = (atMs: number, stepSeconds = 30) => Math.floor(atMs / 1000 / stepSeconds);

export function totp(key: Buffer, atMs: number, opts: { digits?: number; algorithm?: 'sha1' | 'sha256' | 'sha512'; stepSeconds?: number } = {}): string {
  return hotp(key, totpStep(atMs, opts.stepSeconds), opts.digits ?? 6, opts.algorithm ?? 'sha1');
}

/**
 * Produces codes for one base32 secret without reusing a code inside the same 30-second step (Cognito rejects a
 * reused code). If the current step was already used, waits for the next one.
 */
export class TotpGenerator {
  private lastStep = -1;
  constructor(
    private readonly secret: string,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  async next(): Promise<string> {
    let t = this.now();
    if (totpStep(t) <= this.lastStep) {
      await this.sleep((this.lastStep + 1) * 30_000 - t + 250);
      t = this.now();
    }
    this.lastStep = totpStep(t);
    return totp(base32Decode(this.secret), t);
  }
}
