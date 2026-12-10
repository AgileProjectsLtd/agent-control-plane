// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** ULID: 48-bit millisecond timestamp + 80 bits of randomness, Crockford base32. */
export function ulid(now: number = Date.now()): string {
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = ENCODING[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const rand = randomBytes(16);
  let r = '';
  for (let i = 0; i < 16; i++) r += ENCODING[rand[i]! % 32];
  return time + r;
}

export const prefixedId = (prefix: string, now?: number) => `${prefix}_${ulid(now).toLowerCase()}`;

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

export const isoNow = (clock: Clock) => clock.now().toISOString();
export const utcDay = (d: Date | string) => (typeof d === 'string' ? d : d.toISOString()).slice(0, 10);
export const utcMonth = (d: Date | string) => (typeof d === 'string' ? d : d.toISOString()).slice(0, 7);
export const pad = (n: number, width = 10) => String(n).padStart(width, '0');
export const epochSeconds = (d: Date) => Math.floor(d.getTime() / 1000);
