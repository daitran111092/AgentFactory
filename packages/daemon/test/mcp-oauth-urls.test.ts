import { describe, it, expect } from 'vitest';
import { McpOAuthUrls } from '../src/mcp/oauthUrls.ts';

const store = (init?: string) => {
  const m = new Map<string, string>(init === undefined ? [] : [['mcp_oauth_urls', init]]);
  return { getSetting: (k: string) => m.get(k) ?? null, setSetting: (k: string, v: string) => { m.set(k, v); } };
};

describe('McpOAuthUrls', () => {
  it('adds urls once', () => {
    const o = new McpOAuthUrls(store());
    o.add('https://a/mcp'); o.add('https://a/mcp'); o.add('https://b/mcp');
    expect(o.list()).toEqual(['https://a/mcp', 'https://b/mcp']);
  });
  it('garbage in the store reads as []', () => {
    expect(new McpOAuthUrls(store('{nope')).list()).toEqual([]);
    expect(new McpOAuthUrls(store('{"a":1}')).list()).toEqual([]);
  });
});
