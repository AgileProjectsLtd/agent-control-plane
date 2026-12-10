// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// During `vite dev`, API calls are proxied to the local demo server (`pnpm dev`).
const target = process.env.ACP_DEV_SERVER ?? 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  // Relative asset URLs: the console may be served under a path prefix (see src/base.ts).
  base: './',
  build: { outDir: 'dist', sourcemap: false, emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      '/api': target,
      '/local': target,
      '/config.json': target,
    },
  },
});
