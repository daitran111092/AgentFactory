import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ruleFor, addAllowRule } from '../src/interactions/rules.ts';

describe('ruleFor', () => {
  it('builds precise rules', () => {
    expect(ruleFor('Bash', { command: 'pnpm test' })).toBe('Bash(pnpm test)');
    expect(ruleFor('WebFetch', { url: 'https://docs.example.com/a' })).toBe('WebFetch(domain:docs.example.com)');
    expect(ruleFor('WebFetch', { url: 'not a url' })).toBe('WebFetch');
    expect(ruleFor('mcp__x__y', {})).toBe('mcp__x__y');
  });
});

describe('addAllowRule', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'af-rules-'));
  it('creates the settings file', () => {
    const d = tmp();
    expect(addAllowRule(d, 'Bash(ls)')).toBe(true);
    expect(JSON.parse(readFileSync(join(d, '.claude', 'settings.local.json'), 'utf8'))).toEqual({ permissions: { allow: ['Bash(ls)'] } });
  });
  it('preserves existing keys and does not duplicate', () => {
    const d = tmp(); mkdirSync(join(d, '.claude'));
    writeFileSync(join(d, '.claude', 'settings.local.json'), JSON.stringify({ env: { A: '1' }, permissions: { allow: ['Read'], deny: ['Bash(rm *)'] } }));
    addAllowRule(d, 'Bash(ls)'); addAllowRule(d, 'Bash(ls)');
    expect(JSON.parse(readFileSync(join(d, '.claude', 'settings.local.json'), 'utf8')))
      .toEqual({ env: { A: '1' }, permissions: { allow: ['Read', 'Bash(ls)'], deny: ['Bash(rm *)'] } });
  });
  it('leaves an invalid file untouched', () => {
    const d = tmp(); mkdirSync(join(d, '.claude'));
    writeFileSync(join(d, '.claude', 'settings.local.json'), '{ broken');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(addAllowRule(d, 'Bash(ls)')).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not valid JSON'));
    warn.mockRestore();
    expect(readFileSync(join(d, '.claude', 'settings.local.json'), 'utf8')).toBe('{ broken');
  });
});
