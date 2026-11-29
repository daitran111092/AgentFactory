import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, ConflictError } from '../src/api';

afterEach(() => vi.unstubAllGlobals());
const stub = (status: number, body: unknown) => {
  const f = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', f);
  return f;
};

describe('Api.writeFile', () => {
  it('PUTs the body and returns the result', async () => {
    const f = stub(200, { mtimeMs: 5, size: 3 });
    expect(await Api.writeFile('/r', 'a.md', 'abc', 4)).toEqual({ mtimeMs: 5, size: 3 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/fs/write');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ root: '/r', path: 'a.md', content: 'abc', baseMtimeMs: 4 });
  });
  it('maps 409 to ConflictError carrying the disk mtime', async () => {
    stub(409, { error: 'conflict', mtimeMs: 99 });
    const e = await Api.writeFile('/r', 'a.md', 'abc', 4).catch((x) => x);
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.mtimeMs).toBe(99);
  });
  it('other failures stay ApiError', async () => {
    stub(403, { error: 'outside root' });
    await expect(Api.writeFile('/r', 'a.md', 'abc', null)).rejects.toMatchObject({ status: 403 });
  });
});
