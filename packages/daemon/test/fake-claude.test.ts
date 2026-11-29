import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { FAKE_CLAUDE, writeScenario } from './helpers.ts';

describe('fake-claude', () => {
  it('emits init, scripted steps and a result per user message', async () => {
    const scenario = writeScenario({ turns: [{ match: '^hi', steps: [{ text: 'hello there' }, { tool: { id: 't1', name: 'Read', input: { file_path: '/a' }, result: 'content' } }] }] });
    const p = spawn(process.execPath, [FAKE_CLAUDE, '-p', '--resume', 'abc'], { env: { ...process.env, FAKE_CLAUDE_SCENARIO: scenario } });
    const lines: any[] = [];
    readline.createInterface({ input: p.stdout }).on('line', (l) => lines.push(JSON.parse(l)));
    p.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }) + '\n');
    p.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'other' }] } }) + '\n');
    p.stdin.end();
    await new Promise((r) => p.on('close', r));
    expect(lines[0]).toMatchObject({ type: 'system', subtype: 'init', session_id: 'abc' });
    expect(lines.map((l) => l.type)).toEqual(['system', 'assistant', 'assistant', 'user', 'result', 'assistant', 'result']);
    expect(lines[5].message.content[0].text).toBe('echo: other');
  });
});
