// README screenshots: a demo daemon (fake-claude, demo projects under a throwaway HOME) + a local relay for the phone shots.
// Run: pnpm screenshots   (writes docs/images/*.png)
import { defineConfig } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const demo = '/tmp/af-demo';
const home = join(demo, 'home');
const data = join(home, '.agent-factory');
const RELAY_PORT = 4895, DAEMON_PORT = 4896, BRIDGE_SECRET = 'demo-secret', PHONE_TOKEN = 'demo-phone';

if (!process.env.AF_DEMO_READY) {
  rmSync(demo, { recursive: true, force: true });
  const file = (p: string, body: string) => { mkdirSync(resolve(p, '..'), { recursive: true }); writeFileSync(p, body); };
  const proj = (name: string) => join(home, 'Projects', name);

  file(join(proj('storefront'), 'package.json'), JSON.stringify({ name: 'storefront', version: '2.4.0', scripts: { dev: 'vite', test: 'vitest', e2e: 'playwright test' } }, null, 2) + '\n');
  file(join(proj('storefront'), 'README.md'), '# Storefront\n\nThe web shop: catalogue, cart and checkout.\n\n## Getting started\n\n```bash\npnpm install\npnpm dev\n```\n\n## Architecture\n\n| Layer | Tech |\n|---|---|\n| UI | React + Vite |\n| API | Fastify |\n| DB | PostgreSQL |\n\n> Payments go through the `payment` module only.\n');
  file(join(proj('storefront'), 'src/theme.ts'), "export const theme = (dark: boolean) => ({\n  bg: dark ? '#0f1115' : '#fff',\n  fg: dark ? '#e6e6e6' : '#111',\n  accent: '#4f8cff',\n});\n");
  file(join(proj('storefront'), 'src/components/ThemeToggle.tsx'), "import { useState } from 'react';\n\nexport function ThemeToggle() {\n  const [dark, setDark] = useState(() => localStorage.getItem('dark') === '1');\n  const flip = () => {\n    localStorage.setItem('dark', dark ? '0' : '1');\n    setDark(!dark);\n  };\n  return <button onClick={flip} aria-label=\"Toggle dark mode\">{dark ? '☀️' : '🌙'}</button>;\n}\n");
  file(join(proj('storefront'), 'src/checkout/index.ts'), "import { totals } from './totals';\n\nexport async function checkout(cart: Cart, pay: PaymentMethod) {\n  const { subtotal, tax, total } = totals(cart);\n  const order = await api.orders.create({ items: cart.items, total });\n  await pay.charge(order.id, total);\n  return { order, subtotal, tax };\n}\n");
  file(join(proj('storefront'), 'src/checkout/totals.ts'), 'export const totals = (cart: Cart) => {\n  const subtotal = cart.items.reduce((s, i) => s + i.price * i.qty, 0);\n  const tax = Math.round(subtotal * 0.1);\n  return { subtotal, tax, total: subtotal + tax };\n};\n');
  file(join(proj('storefront'), 'src/api/orders.ts'), "export const orders = { create: (o: NewOrder) => http.post<Order>('/orders', o) };\n");
  file(join(proj('storefront'), 'docs/landing.html'), '<!doctype html><html><body style="font-family:sans-serif;padding:24px"><h1>Storefront 2.4</h1><p>Dark mode, faster checkout.</p></body></html>\n');
  file(join(proj('storefront'), '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest'] } } }, null, 2));
  file(join(proj('mobile-app'), 'package.json'), JSON.stringify({ name: 'mobile-app', version: '1.0.0' }, null, 2));
  file(join(proj('mobile-app'), 'App.tsx'), 'export default function App() { return null; }\n');
  file(join(proj('orders-api'), 'package.json'), JSON.stringify({ name: 'orders-api', version: '0.3.0' }, null, 2));
  file(join(proj('orders-api'), 'src/server.ts'), "import Fastify from 'fastify';\nconst app = Fastify();\napp.get('/health', async () => ({ ok: true }));\nawait app.listen({ port: 3000 });\n");

  file(join(home, '.zshrc'), "PROMPT='%F{cyan}%~%f $ '\n");
  file(join(home, '.claude.json'), JSON.stringify({ mcpServers: { github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' }, sentry: { command: 'npx', args: ['-y', 'mcp-remote', 'https://mcp.sentry.dev/mcp'] } } }, null, 2));
  file(join(home, '.claude/fake-auth.json'), JSON.stringify({ loggedIn: true, email: 'you@example.com', plan: 'max' }));
  file(join(data, 'relay.json'), JSON.stringify({ relayUrl: `ws://127.0.0.1:${RELAY_PORT}/bridge`, bridgeSecret: BRIDGE_SECRET }));
  mkdirSync(join(home, '.claude/projects'), { recursive: true });
  process.env.AF_DEMO_READY = '1';
}

const now = Math.floor(Date.now() / 1000);
const rateLimit = { status: 'allowed', resetsAt: now + 2 * 3600, rateLimitType: 'five_hour',
  unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: now + 2 * 3600 + 41 * 60 }, seven_day: { utilization: 0.18, resetsAt: now + 4 * 86400 } } };

Object.assign(process.env, { AF_DEMO_HOME: home, AF_DEMO_DATA: data, AF_DEMO_RELAY: `http://127.0.0.1:${RELAY_PORT}`, AF_DEMO_PHONE_TOKEN: PHONE_TOKEN });

export default defineConfig({
  testDir: '.',
  testMatch: 'shots.spec.ts',
  workers: 1,
  timeout: 180_000,
  use: { baseURL: `http://127.0.0.1:${DAEMON_PORT}`, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' },
  webServer: [{
    command: 'node --import tsx packages/relay/src/main.ts',
    cwd: root,
    url: `http://127.0.0.1:${RELAY_PORT}/healthz`,
    reuseExistingServer: false,
    env: { RELAY_PORT: String(RELAY_PORT), RELAY_BRIDGE_SECRET: BRIDGE_SECRET, RELAY_UI_DIR: join(root, 'packages/relay-ui/dist'), RELAY_TEST_TOKEN: PHONE_TOKEN },
  }, {
    command: 'node --import tsx packages/daemon/src/main.ts',
    cwd: root,
    url: `http://127.0.0.1:${DAEMON_PORT}/`,
    reuseExistingServer: false,
    env: {
      HOME: home, SHELL: '/bin/zsh', USER: 'you',
      FACTORY_PORT: String(DAEMON_PORT), FACTORY_DATA_DIR: data,
      FACTORY_CLAUDE_BIN: join(root, 'packages/fake-claude/bin/fake-claude.mjs'),
      FACTORY_CODEX_BIN: 'off',
      FACTORY_OPENCODE_BIN: 'off',
      FAKE_CLAUDE_SCENARIO: join(root, 'scripts/screenshots/scenario.json'),
      FAKE_CLAUDE_HOME: join(home, '.claude'),
      FAKE_CLAUDE_RATE_LIMIT: JSON.stringify(rateLimit),
      FACTORY_UI_DIR: join(root, 'packages/ui/dist'),
    },
  }],
});
