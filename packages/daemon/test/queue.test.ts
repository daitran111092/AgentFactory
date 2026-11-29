import { describe, it, expect } from 'vitest';
import { AsyncQueue } from '../src/util/queue.ts';

describe('AsyncQueue', () => {
  it('delivers pushed items in order and ends after close', async () => {
    const q = new AsyncQueue<number>();
    q.push(1); q.push(2);
    setTimeout(() => { q.push(3); q.close(); }, 10);
    const got: number[] = [];
    for await (const v of q) got.push(v);
    expect(got).toEqual([1, 2, 3]);
  });
  it('ignores pushes after close', async () => {
    const q = new AsyncQueue<number>();
    q.close(); q.push(9);
    const got: number[] = [];
    for await (const v of q) got.push(v);
    expect(got).toEqual([]);
  });
});
