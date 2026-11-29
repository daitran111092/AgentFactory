import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 20000, pool: 'forks',
  // Never read the developer's real ~/.claude.json (user / local scope MCP servers) in tests.
  env: { FACTORY_CLAUDE_JSON: '/nonexistent/af-test/.claude.json' } } });
