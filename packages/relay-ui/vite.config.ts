/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:8080', ws: true },
    },
  },
  // jsdom is enabled per component test file via `// @vitest-environment jsdom`
  // plus `import '@testing-library/jest-dom/vitest'` (same mechanism as @af/ui).
  test: { include: ['test/**/*.test.ts', 'test/**/*.test.tsx'] },
});
