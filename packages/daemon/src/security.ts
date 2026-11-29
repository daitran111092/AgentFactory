import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Guard { hosts: Set<string>; origins: Set<string>; token: string }

/**
 * Return the token for this daemon instance. Reuses an existing
 * `<dataDir>/token` when it's a well-formed 24-byte hex string, so
 * `pnpm release:local` restarts keep the same token and the UI's
 * localStorage stays valid (no "paste new token" prompt after every
 * restart). Generates fresh only when the file is missing / malformed.
 * Set env `AF_ROTATE_TOKEN=1` to force rotation on next start.
 */
export function createToken(dataDir: string): string {
  const file = join(dataDir, 'token');
  let token = '';
  if (!process.env.AF_ROTATE_TOKEN && existsSync(file)) {
    try {
      const raw = readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{48}$/.test(raw)) token = raw;
    } catch { /* fall through to fresh */ }
  }
  if (!token) token = randomBytes(24).toString('hex');
  writeFileSync(file, token, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

export function makeGuard(port: number, devOrigins: string[], token: string): Guard {
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...devOrigins]);
  const hosts = new Set([...origins].map((o) => new URL(o).host));
  return { hosts, origins, token };
}

const same = (a: string, b: string) => {
  // Compare byte lengths (not string lengths) before calling into
  // timingSafeEqual: a non-ASCII string's UTF-8 byte length can differ from
  // its JS string length even when two strings have equal `.length`, and
  // timingSafeEqual throws on mismatched buffer lengths instead of returning
  // false. An uncaught throw here would surface as a 500, not the intended 401.
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

export function checkAccess(
  g: Guard,
  h: { host?: string; origin?: string; authorization?: string; queryToken?: string },
  allowQueryToken: boolean,
): 200 | 401 | 403 {
  if (!h.host || !g.hosts.has(h.host)) return 403;
  if (h.origin !== undefined && !g.origins.has(h.origin)) return 403;
  const bearer = h.authorization?.startsWith('Bearer ') ? h.authorization.slice(7) : undefined;
  if (bearer && same(bearer, g.token)) return 200;
  if (allowQueryToken && h.queryToken && same(h.queryToken, g.token)) return 200;
  return 401;
}
