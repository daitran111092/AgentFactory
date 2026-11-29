import { describe, it, expect } from 'vitest';
import { writeFileSync, readFileSync, chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ClaudeAuthCli, parseAuthStatus, terminalLoginCommand } from '../src/accounts/auth.ts';
import { FAKE_CLAUDE, tmpDir } from './helpers.ts';

const cli = () => new ClaudeAuthCli({ command: process.execPath, args: [FAKE_CLAUDE] });

describe('parseAuthStatus', () => {
  it('reads the 2.1.284 JSON', () => {
    expect(parseAuthStatus('{"loggedIn":true,"email":"a@b.c","subscriptionType":"pro"}')).toEqual({ loggedIn: true, email: 'a@b.c', plan: 'pro' });
  });
  it('treats garbage as logged out', () => {
    expect(parseAuthStatus('')).toEqual({ loggedIn: false, email: null, plan: null });
    expect(parseAuthStatus('Not logged in')).toEqual({ loggedIn: false, email: null, plan: null });
    expect(parseAuthStatus('null')).toEqual({ loggedIn: false, email: null, plan: null });
  });
});

describe('ClaudeAuthCli (against fake-claude)', () => {
  it('status → login → status → logout round trip in an account dir', async () => {
    const dir = tmpDir('af-acc-');
    const auth = cli();
    expect(await auth.status(dir)).toMatchObject({ loggedIn: false });
    auth.login(dir);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await auth.status(dir)).toMatchObject({ loggedIn: true, plan: 'pro' });
    await auth.logout(dir);
    expect(await auth.status(dir)).toMatchObject({ loggedIn: false });
  });

  it('reports logged out when the command cannot run', async () => {
    const auth = new ClaudeAuthCli({ command: '/nonexistent/claude', args: [] });
    expect(await auth.status(tmpDir())).toEqual({ loggedIn: false, email: null, plan: null });
  });

  it('login exposes done: true on exit 0, false when the command cannot run or is cancelled', async () => {
    expect(await cli().login(tmpDir('af-acc-')).done).toBe(true);
    expect(await new ClaudeAuthCli({ command: '/nonexistent/claude', args: [] }).login(tmpDir()).done).toBe(false);
    process.env.FAKE_CLAUDE_LOGIN_DELAY = '2000';
    try {
      const p = cli().login(tmpDir('af-acc-'));
      p.cancel();
      expect(await p.done).toBe(false);
    } finally {
      delete process.env.FAKE_CLAUDE_LOGIN_DELAY;
    }
  });

  it('login is cancellable', async () => {
    const dir = tmpDir('af-acc-');
    process.env.FAKE_CLAUDE_LOGIN_DELAY = '2000';
    try {
      const p = cli().login(dir);
      p.cancel();
      await new Promise((r) => setTimeout(r, 2500));
      expect(await cli().status(dir)).toMatchObject({ loggedIn: false });
    } finally {
      delete process.env.FAKE_CLAUDE_LOGIN_DELAY;
    }
  });
});

// A tiny executable that reports back exactly what the shell parsed: each argv element on its own
// line, and the CLAUDE_CONFIG_DIR it saw. Used to prove terminalLoginCommand's shell-quoting round trips.
function makeProbeScript(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const script = join(dir, `probe.sh`);
  writeFileSync(script, '#!/bin/sh\nfor a in "$@"; do printf "ARG<%s>\\n" "$a"; done\nprintf "ENV<%s>\\n" "${CLAUDE_CONFIG_DIR-<unset>}"\n');
  chmodSync(script, 0o755);
  return script;
}

describe('terminalLoginCommand', () => {
  it('quotes a configDir and command/args containing spaces and single quotes so a real shell parses them back exactly', () => {
    const scriptDir = join(tmpDir('af-term-'), `weird ' dir`);
    const script = makeProbeScript(scriptDir);
    const claude = { command: script, args: [`va'lue with space`] };
    const configDir = `/tmp/dir with space and ' quote`;

    const line = terminalLoginCommand(claude, configDir);
    const { status, stdout, stderr } = spawnSync('sh', ['-c', line]);
    expect(stderr.toString()).toBe('');
    expect(status).toBe(0);
    const out = stdout.toString();
    expect(out).toContain(`ARG<${claude.args[0]}>`);
    expect(out).toContain('ARG<auth>');
    expect(out).toContain('ARG<login>');
    expect(out).toContain('ARG<--claudeai>');
    expect(out).toContain(`ENV<${configDir}>`);
  });

  it('emits `unset CLAUDE_CONFIG_DIR;` for a null configDir, clearing any inherited value before running the command', () => {
    const script = makeProbeScript(tmpDir('af-term-'));
    const claude = { command: script, args: [] };

    const line = terminalLoginCommand(claude, null);
    expect(line).toContain('unset CLAUDE_CONFIG_DIR;');
    // Prove it actually clears an inherited value, not just that the shell had none to begin with.
    const { status, stdout } = spawnSync('sh', ['-c', line], { env: { ...process.env, CLAUDE_CONFIG_DIR: '/should/be/cleared' } });
    expect(status).toBe(0);
    expect(stdout.toString()).toContain('ENV<<unset>>');
  });
});
