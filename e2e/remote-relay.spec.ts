import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { buildRelay } from '../packages/relay/src/server.ts';
import { loadRelayConfig } from '../packages/relay/src/config.ts';

// `ws` is a dependency of @af/relay only (not hoisted), so resolve it from that package.
// Untyped on purpose: @types/ws is likewise not resolvable from the repo root.
const WebSocket: any = createRequire(resolve(import.meta.dirname, '../packages/relay/package.json'))('ws');

const uiDir = resolve(import.meta.dirname, '../packages/relay-ui/dist');
const ev = (body: Record<string, unknown>, seq: number) => ({ ...body, seq, at: new Date().toISOString() });

let app: Awaited<ReturnType<typeof buildRelay>>;
let port: number;
let bridge: any;
const received: any[] = [];
const sendEvent = (e: Record<string, unknown>) => bridge.send(JSON.stringify({ t: 'event', event: e }));

test.beforeAll(async () => {
  process.env.RELAY_TEST_TOKEN = 'e2e';
  app = await buildRelay(loadRelayConfig({ RELAY_BRIDGE_SECRET: 'bsec', RELAY_PORT: '8080' /* unused: we listen on an ephemeral port below */,RELAY_UI_DIR: uiDir }));
  await app.listen({ host: '127.0.0.1', port: 0 });
  port = (app.server.address() as { port: number }).port;

  // Fake bridge: stands in for the Mac daemon's outbound relay client.
  bridge = new WebSocket(`ws://127.0.0.1:${port}/bridge?secret=bsec`);
  bridge.on('message', (raw: unknown) => { received.push(JSON.parse(String(raw))); });
  await new Promise<void>((res, rej) => { bridge.once('open', () => res()); bridge.once('error', rej); });
  bridge.send(JSON.stringify({ t: 'hello', lastSeq: 0 }));
  // The phone disables answer buttons until the bridge has sent its full state.
  bridge.send(JSON.stringify({ t: 'sync', sessions: [], interactions: [], projects: [], groups: [] }));
});

test.afterAll(async () => {
  bridge?.close();
  await app?.close();
  delete process.env.RELAY_TEST_TOKEN;
});

test('phone PWA sees an update, sends a prompt, answers a permission', async ({ page }) => {
  await page.goto(`http://127.0.0.1:${port}/?token=e2e`);
  // Connected to the relay and bridge is online (top-bar pill says Mac online, no offline banner).
  await expect(page.getByRole('status')).toHaveText(/Mac online/);
  await expect(page.locator('.banner-offline')).toHaveCount(0);

  // 1. session appears in the list (live event path)
  sendEvent(ev({ t: 'session.created', session: { id: 's1', projectId: 'p1', title: 'E2E Session', state: 'waiting' } }, 1));
  const row = page.getByText('E2E Session');
  await expect(row).toBeVisible();

  // 2. open it
  await row.click();
  await expect(page.getByRole('button', { name: /back/i })).toBeVisible();

  // 3. assistant message streams in
  sendEvent(ev({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'hello from mac' }, 2));
  await expect(page.getByText('hello from mac')).toBeVisible();

  // 4. send a prompt; the bridge receives the sendMessage command
  await page.getByRole('textbox').fill('run tests');
  await page.getByRole('button', { name: /send/i }).click();
  await expect.poll(() => received).toContainEqual(expect.objectContaining({
    t: 'cmd', cmd: expect.objectContaining({ t: 'sendMessage', sessionId: 's1', text: 'run tests' }),
  }));

  // 5. redacted permission interaction; answer Yes
  sendEvent(ev({
    t: 'interaction.raised',
    interaction: {
      id: 'i1', sessionId: 's1', kind: 'permission', status: 'pending', answer: null, createdAt: '', answeredAt: null,
      payload: { kind: 'permission', toolName: 'Bash', input: {}, toolUseId: null },
    },
  }, 3));
  await expect(page.getByText('Bash')).toBeVisible();
  await page.getByRole('button', { name: 'Yes' }).click();
  await expect.poll(() => received).toContainEqual(expect.objectContaining({
    t: 'cmd', cmd: { t: 'answer', interactionId: 'i1', answer: { kind: 'permission', decision: 'allow' } },
  }));
});
