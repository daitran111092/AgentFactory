import { describe, it, expect } from 'vitest';
import { statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createToken, makeGuard, checkAccess } from '../src/security.ts';
import { tmpDir } from './helpers.ts';

describe('security', () => {
  it('creates a fresh 0600 token file, and reuses it on subsequent calls so restarts keep the UI logged in', () => {
    const d = tmpDir();
    const a = createToken(d);
    const b = createToken(d);
    expect(a).toMatch(/^[0-9a-f]{48}$/);
    expect(b).toBe(a);
    expect(readFileSync(join(d, 'token'), 'utf8')).toBe(a);
    expect(statSync(join(d, 'token')).mode & 0o777).toBe(0o600);
  });

  it('rotates the token when AF_ROTATE_TOKEN=1 is set', () => {
    const d = tmpDir();
    const a = createToken(d);
    process.env.AF_ROTATE_TOKEN = '1';
    try {
      const b = createToken(d);
      expect(b).not.toBe(a);
      expect(b).toMatch(/^[0-9a-f]{48}$/);
    } finally { delete process.env.AF_ROTATE_TOKEN; }
  });

  const g = makeGuard(4870, ['http://localhost:5173'], 'secret');
  const ok = { host: '127.0.0.1:4870', authorization: 'Bearer secret' };
  it('accepts the right host, origin and token', () => {
    expect(checkAccess(g, ok, false)).toBe(200);
    expect(checkAccess(g, { ...ok, host: 'localhost:4870', origin: 'http://localhost:4870' }, false)).toBe(200);
    expect(checkAccess(g, { ...ok, host: 'localhost:5173', origin: 'http://localhost:5173' }, false)).toBe(200);
  });
  it('rejects DNS-rebinding hosts and foreign origins', () => {
    expect(checkAccess(g, { ...ok, host: 'evil.com:4870' }, false)).toBe(403);
    expect(checkAccess(g, { ...ok, origin: 'https://evil.com' }, false)).toBe(403);
    expect(checkAccess(g, { ...ok, origin: 'null' }, false)).toBe(403);
  });
  it('requires the token; query token only where allowed', () => {
    expect(checkAccess(g, { host: ok.host }, false)).toBe(401);
    expect(checkAccess(g, { host: ok.host, authorization: 'Bearer nope' }, false)).toBe(401);
    expect(checkAccess(g, { host: ok.host, queryToken: 'secret' }, false)).toBe(401);
    expect(checkAccess(g, { host: ok.host, queryToken: 'secret' }, true)).toBe(200);
  });
  it('rejects a non-ASCII bearer token instead of throwing', () => {
    expect(checkAccess(g, { host: ok.host, authorization: 'Bearer éééééé' }, false)).toBe(401);
  });
});
