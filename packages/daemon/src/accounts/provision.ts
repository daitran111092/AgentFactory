import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

/** Entries of ~/.claude every account shares (spec §4.1). `projects` is mandatory: resume + History need one transcript store. */
export const SHARED_ENTRIES = ['projects', 'settings.json', 'CLAUDE.md', 'RTK.md', 'skills', 'plugins', 'agents', 'commands', 'hooks'] as const;

/** Entries of ~/.codex every Codex account shares. `auth.json` is deliberately absent: each account logs in on its own. */
export const CODEX_SHARED_ENTRIES = ['sessions', 'archived_sessions', 'config.toml', 'AGENTS.md', 'skills', 'rules'] as const;

const lexists = (p: string) => { try { lstatSync(p); return true; } catch { return false; } };

export function provisionAccountDir(dir: string, claudeHome: string): void {
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(claudeHome, 'projects'), { recursive: true });
  for (const name of SHARED_ENTRIES) {
    const target = join(claudeHome, name);
    const link = join(dir, name);
    if (!existsSync(target) || lexists(link)) continue;
    symlinkSync(target, link);
  }
}

export function provisionCodexDir(dir: string, codexHome: string): void {
  mkdirSync(dir, { recursive: true });
  // Like `projects` for Claude: without them codex would create real per-account dirs that boot never replaces,
  // and a session resumed on another account after an auto-switch would not find its rollout.
  for (const n of ['sessions', 'archived_sessions']) mkdirSync(join(codexHome, n), { recursive: true });
  for (const name of CODEX_SHARED_ENTRIES) {
    const target = join(codexHome, name);
    const link = join(dir, name);
    if (!existsSync(target) || lexists(link)) continue;
    symlinkSync(target, link);
  }
}

/** Deletes an account dir. Symlinks are unlinked first, so nothing behind them (the real ~/.claude) is ever touched. */
export function removeAccountDir(dir: string, accountsRoot: string): void {
  const d = resolve(dir), root = resolve(accountsRoot);
  if (!d.startsWith(root + sep)) throw new Error(`Refusing to remove ${d}: outside ${root}`);
  if (!lexists(d)) return;
  // lstat (not stat): if `d` is itself a symlink, readdirSync below would follow it and unlink
  // symlink children INSIDE the real target (e.g. a real ~/.claude) instead of the account dir.
  if (!lstatSync(d).isDirectory()) throw new Error(`Refusing to remove ${d}: not a directory`);
  for (const e of readdirSync(d, { withFileTypes: true })) if (e.isSymbolicLink()) unlinkSync(join(d, e.name));
  rmSync(d, { recursive: true, force: true });
}
