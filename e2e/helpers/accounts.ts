// Fixture helpers for the accounts e2e spec: flip the default (fake) account's usage-limit flag
// and read back which configDir each claude spawn for a session used (fake-claude's env log).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const authFile = () => join(process.env.E2E_FAKE_DEFAULT_HOME!, 'fake-auth.json');

/** Makes the default (fake) account answer every turn with a usage-limit rejection. */
export function setDefaultLimited(limited: boolean): void {
  const cur = JSON.parse(readFileSync(authFile(), 'utf8'));
  writeFileSync(authFile(), JSON.stringify({ ...cur, limited }));
}

/** configDir of every claude spawn for a daemon session, oldest first (null = default account). */
export function configDirsFor(sessionId: string): (string | null)[] {
  const f = join(process.env.E2E_DATA!, 'fake-env.jsonl');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.session === sessionId).map((r) => r.configDir);
}
