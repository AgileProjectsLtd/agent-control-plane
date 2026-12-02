// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'services/*/test/**/*.test.ts',
      'tests/integration/**/*.test.ts',
      'tests/security/**/*.test.ts',
      'infra/cdk/test/**/*.test.ts',
      'scripts/test/**/*.test.ts',
      'examples/*/test/**/*.test.ts',
      'apps/console/test/**/*.test.ts',
      'tests/docs/**/*.test.ts',
    ],
    environment: 'node',
    testTimeout: 30000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: 'coverage',
      // Product source only (tests, generated types, scripts and examples are excluded).
      include: ['packages/*/src/**/*.ts', 'services/*/src/**/*.ts'],
      exclude: ['packages/contracts/src/generated/**', '**/*.d.ts'],
    },
  },
});
