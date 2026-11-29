/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  // Character artwork enters a bundle only on request; see src/themes/art.ts.
  resolve: { alias: process.env.VITE_AF_ART === '1' ? [{ find: './art-files.ts', replacement: fileURLToPath(new URL('./src/themes/art-files.local.ts', import.meta.url)) }] : [] },
  server: {
    port: 5173,
    proxy: {
      '/api/fs/ws': { target: 'ws://127.0.0.1:4871', ws: true },
      '/api': 'http://127.0.0.1:4871',
      '/ws': { target: 'ws://127.0.0.1:4871', ws: true },
    },
  },
  test: { include: ['test/**/*.test.ts', 'test/**/*.test.tsx'] },
});
