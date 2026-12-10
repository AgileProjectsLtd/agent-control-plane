// SPDX-License-Identifier: Apache-2.0
// Deterministic pseudo-random numbers (mulberry32) for repeatable synthetic scenarios.
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 32-bit hash of strings (FNV-1a) used to derive sub-seeds. */
export function hash32(...parts: Array<string | number>): number {
  let h = 0x811c9dc5;
  for (const ch of parts.join('|')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export const between = (r: () => number, [min, max]: readonly number[]) => Math.round(min! + r() * (max! - min!));
export const chance = (r: () => number, percent: number) => r() * 100 < percent;
