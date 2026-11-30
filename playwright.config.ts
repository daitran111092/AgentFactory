import { defineConfig } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const data = process.env.E2E_DATA ?? mkdtempSync(join(tmpdir(), 'af-e2e-'));
const project = process.env.E2E_PROJECT ?? mkdtempSync(join(tmpdir(), 'af-e2e-project-'));
const history = process.env.E2E_HISTORY ?? mkdtempSync(join(tmpdir(), 'af-e2e-history-'));
if (!process.env.E2E_DATA) {
  const dir = join(history, project.replace(/\//g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'old-1.jsonl'), [
    { type: 'user', cwd: project, sessionId: 'old-1', timestamp: '2026-09-20T09:00:00Z', message: { role: 'user', content: 'Refactor the risk service' } },
    { type: 'assistant', cwd: project, sessionId: 'old-1', timestamp: '2026-09-20T09:00:05Z', message: { content: [{ type: 'text', text: 'Refactored RiskService.' }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');
}
Object.assign(process.env, { E2E_DATA: data, E2E_PROJECT: project, E2E_HISTORY: history });

const fakeDefaultHome = join(data, 'fake-default-home');
const claudeHome = join(data, 'claude-home');
mkdirSync(fakeDefaultHome, { recursive: true });
mkdirSync(join(claudeHome, 'projects'), { recursive: true });
writeFileSync(join(fakeDefaultHome, 'fake-auth.json'), JSON.stringify({ loggedIn: true, email: 'default@fake', plan: 'pro' }));
Object.assign(process.env, { E2E_FAKE_DEFAULT_HOME: fakeDefaultHome });

// Second daemon for the Codex spec: fake-codex as the Codex CLI (the shared daemon above keeps Codex 'off').
const codexData = process.env.E2E_CODEX_DATA ?? mkdtempSync(join(tmpdir(), 'af-e2e-codex-'));
const codexProject = process.env.E2E_CODEX_PROJECT ?? mkdtempSync(join(tmpdir(), 'af-e2e-codex-project-'));
const codexHome = join(codexData, 'fake-codex-home');
mkdirSync(codexHome, { recursive: true });
mkdirSync(join(codexData, 'claude-projects'), { recursive: true });
writeFileSync(join(codexHome, 'state.json'), JSON.stringify({
  account: { account: { type: 'chatgpt', email: 'codex@fake', planType: 'plus' }, requiresOpenaiAuth: true },
  limits: { ordinaryUsageAllowed: true, rateLimits: { limitId: 'codex',
    primary: { usedPercent: 13, windowDurationMins: 300, resetsAt: 1795882416 },
    secondary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: 1796114029 }, planType: 'plus', rateLimitReachedType: null } },
}));
Object.assign(process.env, { E2E_CODEX_DATA: codexData, E2E_CODEX_PROJECT: codexProject });

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 30_000,
  use: { baseURL: 'http://127.0.0.1:4898' },
  webServer: [{
    command: 'node --import tsx packages/daemon/src/main.ts',
    cwd: root,
    url: 'http://127.0.0.1:4898/',
    reuseExistingServer: false,
    env: {
      FACTORY_PORT: '4898', FACTORY_DATA_DIR: data, FACTORY_CLAUDE_PROJECTS: history,
      FACTORY_CLAUDE_BIN: join(root, 'packages/fake-claude/bin/fake-claude.mjs'),
      FAKE_CLAUDE_SCENARIO: join(root, 'e2e/scenario.json'),
      FAKE_CLAUDE_ARGV_FILE: join(data, 'fake-argv.jsonl'),
      FAKE_CLAUDE_CONTROL_FILE: join(data, 'fake-control.jsonl'),
      FACTORY_UI_DIR: join(root, 'packages/ui/dist'),
      FAKE_CLAUDE_HOME: fakeDefaultHome,
      FACTORY_CLAUDE_HOME: claudeHome,
      FAKE_CLAUDE_ENV_FILE: join(data, 'fake-env.jsonl'),
      FAKE_CLAUDE_LOGIN_EMAIL: 'second@fake',
      FACTORY_GH_BIN: join(root, 'e2e/fixtures/fake-gh.mjs'),
      FACTORY_CODEX_BIN: 'off',
      FACTORY_OPENCODE_BIN: 'off',
      FAKE_GH_STATE: join(data, 'fake-gh.json'),
      FACTORY_CI_POLL_MS: '300',
    },
  }, {
    command: 'node --import tsx packages/daemon/src/main.ts',
    cwd: root,
    url: 'http://127.0.0.1:4899/',
    reuseExistingServer: false,
    env: {
      FACTORY_PORT: '4899', FACTORY_DATA_DIR: codexData, FACTORY_CLAUDE_PROJECTS: join(codexData, 'claude-projects'),
      FACTORY_CLAUDE_BIN: join(root, 'packages/fake-claude/bin/fake-claude.mjs'),
      FAKE_CLAUDE_SCENARIO: join(root, 'e2e/scenario.json'),
      FAKE_CLAUDE_HOME: join(codexData, 'fake-claude-home'),
      FACTORY_CLAUDE_HOME: join(codexData, 'claude-home'),
      FACTORY_UI_DIR: join(root, 'packages/ui/dist'),
      FACTORY_GH_BIN: join(root, 'e2e/fixtures/fake-gh.mjs'),
      FAKE_GH_STATE: join(codexData, 'fake-gh.json'),
      FACTORY_OPENCODE_BIN: 'off',
      FACTORY_CODEX_BIN: join(root, 'packages/fake-claude/bin/fake-codex.mjs'),
      FAKE_CODEX_SCENARIO: join(root, 'e2e/fixtures/codex-scenario.json'),
      FAKE_CODEX_STATE: join(codexData, 'fake-codex-state.json'),
      FAKE_CODEX_HOME: codexHome,
    },
  }],
});
