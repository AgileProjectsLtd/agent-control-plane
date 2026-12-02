// SPDX-License-Identifier: Apache-2.0
// Live acceptance suite against a REAL installation. Never part of `pnpm test`.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/live/**/*.test.ts'], environment: 'node', testTimeout: 120_000, hookTimeout: 120_000 },
});
