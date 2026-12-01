import { describe, it, expect } from 'vitest';
import {
  expandPastes, mentionOf, nextPasteId, pasteToken, prunePastes, relativeTo, replaceRange, shouldCollapse, sizeLabel, triggerAt,
} from '../src/components/composerText.ts';

describe('triggerAt', () => {
  it('slash only at the very start, until whitespace', () => {
    expect(triggerAt('/rev', 4)).toEqual({ kind: 'slash', start: 0, end: 4, query: 'rev' });
    expect(triggerAt('/', 1)).toEqual({ kind: 'slash', start: 0, end: 1, query: '' });
    expect(triggerAt('/review now', 11)).toBeNull();
    expect(triggerAt('see /x', 6)).toBeNull();
  });
  it('mention at a word start, query up to the caret', () => {
    expect(triggerAt('look at @src/ma', 15)).toEqual({ kind: 'mention', start: 8, end: 15, query: 'src/ma' });
    expect(triggerAt('@', 1)).toEqual({ kind: 'mention', start: 0, end: 1, query: '' });
    expect(triggerAt('mail a@b', 8)).toBeNull();
    expect(triggerAt('@a done', 7)).toBeNull();
    // caret inside the token: only what is before it counts
    expect(triggerAt('x @abc', 4)).toEqual({ kind: 'mention', start: 2, end: 4, query: 'a' });
  });
});

describe('text edits', () => {
  it('replaceRange puts the caret after the insert', () => {
    expect(replaceRange('hi @sr there', 3, 6, '@src/a.ts ')).toEqual({ text: 'hi @src/a.ts  there', caret: 13 });
  });
  it('mentionOf quotes paths with spaces', () => {
    expect(mentionOf('a/b.ts')).toBe('@a/b.ts');
    expect(mentionOf('My Docs/x.md')).toBe('@"My Docs/x.md"');
  });
  it('relativeTo keeps paths outside cwd absolute', () => {
    expect(relativeTo('/repo', '/repo/src/a.ts')).toBe('src/a.ts');
    expect(relativeTo('/repo/', '/repo/src/a.ts')).toBe('src/a.ts');
    expect(relativeTo('/repo', '/repo2/a.ts')).toBe('/repo2/a.ts');
    expect(relativeTo(undefined, '/x')).toBe('/x');
  });
});

describe('paste blocks', () => {
  const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
  it('collapses at 30 lines or 3000 chars', () => {
    expect(shouldCollapse(long)).toBe(true);
    expect(shouldCollapse('x'.repeat(3000))).toBe(true);
    expect(shouldCollapse('short\ntext')).toBe(false);
  });
  it('expands tokens with content, leaves unknown ones', () => {
    const text = `before ${pasteToken(1, 40)} mid ${pasteToken(7, 3)}`;
    expect(expandPastes(text, { 1: long })).toBe(`before ${long} mid ${pasteToken(7, 3)}`);
  });
  it('prunes blocks whose token is gone; same object when nothing changes', () => {
    const p = { 1: 'a', 2: 'b' };
    expect(prunePastes(`${pasteToken(1, 1)} ${pasteToken(2, 1)}`, p)).toBe(p);
    expect(prunePastes(`${pasteToken(2, 1)}`, p)).toEqual({ 2: 'b' });
  });
  it('nextPasteId', () => {
    expect(nextPasteId({})).toBe(1);
    expect(nextPasteId({ 1: 'a', 4: 'b' })).toBe(5);
  });
});

describe('sizeLabel', () => {
  it('null below 2000 chars, else chars and ~tokens', () => {
    expect(sizeLabel(1999)).toBeNull();
    expect(sizeLabel(2000)).toBe('2,000 chars · 500 tokens'.replace('500', '~500'));
    expect(sizeLabel(12345)).toBe('12,345 chars · ~3.1k tokens');
  });
});
