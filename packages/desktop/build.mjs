#!/usr/bin/env node
// Bundles everything the app runs into dist/: the Electron main + preload, the daemon + permission bridge
// (single files, so the app ships no node_modules) and a copy of the built UI.
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const here = import.meta.dirname;
const at = (...p) => resolve(here, ...p);

rmSync(at('dist'), { recursive: true, force: true });

// `pnpm` is a .cmd on Windows, which needs a shell.
execFileSync('pnpm', ['--filter', '@af/ui', 'build'], { cwd: at('../..'), stdio: 'inherit', shell: process.platform === 'win32' });
const ui = at('../ui/dist');
if (!existsSync(ui)) throw new Error(`UI build not found at ${ui}`);
const ART = /(?:yone-face|azakana|mask|katana|mandala|emblem|monkey|signature|spider-venom|spider-logo)-[^/]*\.(?:png|jpe?g|svg|js)$/;
const leaked = process.env.VITE_AF_ART === '1' ? [] : readdirSync(at('../ui/dist/assets')).filter((f) => ART.test(f));
if (leaked.length) throw new Error(`character artwork in a distributable build: ${leaked.join(', ')}`);
cpSync(ui, at('dist/ui'), { recursive: true });

await build({
  entryPoints: { main: at('../daemon/src/main.ts'), 'permission-bridge': at('../daemon/src/mcp/permission-bridge.ts') },
  outdir: at('dist/daemon'), outExtension: { '.js': '.mjs' },
  bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'warning',
  // ws loads these native accelerators only if present; bundled deps that use require() need one in ESM.
  external: ['bufferutil', 'utf-8-validate'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

await build({
  entryPoints: { main: at('src/main.ts'), preload: at('src/preload.ts') },
  outdir: at('dist'), outExtension: { '.js': '.cjs' },
  bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'warning', external: ['electron'],
});
