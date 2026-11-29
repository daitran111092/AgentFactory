#!/usr/bin/env node
// Starts the installed stable daemon (e.g. after a reboot) and prints its URL; if it is already running, just prints the URL.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stableApp, stableHome, runningStable, startStable, urlFor } from './stable-lib.mjs';

const home = stableHome();
const app = stableApp(home);

const cur = await runningStable(home);
if (cur) {
  console.log(`Bản stable đang chạy (pid ${cur.pid}): ${urlFor(home, cur.port)}`);
  process.exit(0);
}
if (!existsSync(join(app, 'packages/daemon/src/main.ts')) || !existsSync(join(app, 'packages/ui/dist/index.html'))) {
  console.error('Chưa cài bản stable — chạy pnpm release:local');
  process.exit(1);
}
try {
  console.log(`Bản stable đã chạy: ${await startStable(home, app)}`);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
