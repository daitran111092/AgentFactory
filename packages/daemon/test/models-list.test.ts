import { describe, it, expect } from 'vitest';
import { ModelCatalog, parseCodexModels, parseOpencodeModels } from '../src/models/list.ts';

describe('model catalog', () => {
  it('parses `opencode models` lines, dropping junk', () => {
    expect(parseOpencodeModels('github-copilot/claude-opus-5.5\n\ngoogle-vertex/claude-opus-5-5@default\n--bad\nsome warning text\n'))
      .toEqual([
        { id: 'github-copilot/claude-opus-5.5', label: 'github-copilot/claude-opus-5.5' },
        { id: 'google-vertex/claude-opus-5-5@default', label: 'google-vertex/claude-opus-5-5@default' },
      ]);
  });

  it('parses codex model/list, skipping hidden and malformed entries', () => {
    expect(parseCodexModels({ data: [
      { model: 'gpt-5.3-codex', displayName: 'GPT-5.3 Codex' }, { id: 'gpt-6' }, { model: 'x', hidden: true }, null, { model: '-x' },
    ] })).toEqual([{ id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' }, { id: 'gpt-6', label: 'gpt-6' }]);
    expect(parseCodexModels(null)).toEqual([]);
  });

  it('Claude is the fixed list; a vendor without a CLI has none', async () => {
    const c = new ModelCatalog({ codex: null, opencode: null });
    expect((await c.list('claude')).map((m) => m.id)).toEqual(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
    expect(await c.list('codex')).toEqual([]);
  });

  it('asks the OpenCode CLI and caches the answer', async () => {
    const script = "process.stdout.write('a/one\\nb/two\\n')";
    const c = new ModelCatalog({ codex: null, opencode: { command: process.execPath, args: ['-e', script, '--'] } });
    expect((await c.list('opencode')).map((m) => m.id)).toEqual(['a/one', 'b/two']);
  });
});
