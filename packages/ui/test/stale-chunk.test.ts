// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { reloadForStaleChunk } from '../src/stale-chunk.ts';

beforeEach(() => sessionStorage.clear());

describe('stale chunk after a release', () => {
  it('reloads the page once per URL, then gives up (the caller falls back to 2D)', () => {
    const reload = vi.fn();
    expect(reloadForStaleChunk(new TypeError('Failed to fetch dynamically imported module: http://x/assets/W-1.js'), reload, 1000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadForStaleChunk(new TypeError('Failed to fetch dynamically imported module: http://x/assets/W-1.js'), reload, 2000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('tries again after a while (a later release), and ignores other errors', () => {
    const reload = vi.fn();
    reloadForStaleChunk(new Error('Importing a module script failed.'), reload, 0);
    expect(reloadForStaleChunk(new Error('Importing a module script failed.'), reload, 10 * 60_000)).toBe(true);
    expect(reloadForStaleChunk(new Error('WebGL context lost'), reload, 20 * 60_000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
