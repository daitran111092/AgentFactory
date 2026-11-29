import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, writeFileSync, utimesSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { parseHistoryFile, scanHistory, readTranscript, projectSuggestions, buildContinuationPrompt } from '../src/history/reader.ts';
import { tmpDir } from './helpers.ts';

function fixture(root: string, cwd: string, id = 'c-1') {
  const dir = join(root, cwd.replace(/\//g, '-'));
  mkdirSync(dir, { recursive: true });
  const lines = [
    { type: 'user', isMeta: true, cwd, sessionId: id, timestamp: '2026-09-01T10:00:00Z', message: { role: 'user', content: 'Caveat: meta' } },
    { type: 'user', cwd, sessionId: id, timestamp: '2026-09-01T10:00:01Z', message: { role: 'user', content: '<command-name>/clear</command-name>' } },
    { type: 'user', cwd, sessionId: id, timestamp: '2026-09-01T10:00:02Z', message: { role: 'user', content: 'Add risk heatmap\nwith filters' } },
    { type: 'assistant', cwd, sessionId: id, timestamp: '2026-09-01T10:00:05Z', message: { content: [{ type: 'text', text: 'Sure.' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a.ts' } }] } },
    { type: 'user', cwd, sessionId: id, timestamp: '2026-09-01T10:00:06Z', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'code' }] } },
    { type: 'assistant', isSidechain: true, cwd, sessionId: id, timestamp: '2026-09-01T10:00:07Z', message: { content: [{ type: 'text', text: 'side' }] } },
    { type: 'user', cwd, sessionId: id, timestamp: '2026-09-01T10:05:00Z', message: { role: 'user', content: [{ type: 'text', text: 'Now add tests' }] } },
    'not json',
  ];
  const file = join(dir, `${id}.jsonl`);
  writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  return file;
}

describe('history reader', () => {
  it('parses title, cwd, last activity and user turns', async () => {
    const root = tmpDir(); const file = fixture(root, '/work/web');
    expect(await parseHistoryFile(file)).toEqual({ claudeSessionId: 'c-1', projectRoot: '/work/web', title: 'Add risk heatmap', lastAt: '2026-09-01T10:05:00Z', turns: 2, file });
  });

  it('returns null without a cwd', async () => {
    const f = join(tmpDir(), 'x.jsonl'); writeFileSync(f, JSON.stringify({ type: 'user', message: { content: 'hi' } }) + '\n');
    expect(await parseHistoryFile(f)).toBeNull();
  });

  it('scans with an mtime cache and suggests existing roots', async () => {
    const root = tmpDir(); const realProject = tmpDir('af-proj-');
    const file = fixture(root, realProject, 'c-1');
    fixture(root, '/does/not/exist', 'c-2');
    const repo = new Repo(openDb(':memory:'));
    expect(await scanHistory(repo, root)).toHaveLength(2);
    writeFileSync(file, 'garbage\n'); utimesSync(file, new Date(1000), new Date(1000));
    await scanHistory(repo, root);   // changed file re-parsed; unparseable -> previous index entry kept
    expect(repo.getHistory('c-1')?.title).toBe('Add risk heatmap');
    expect(projectSuggestions(repo)).toEqual([realProject]);
    expect(await scanHistory(repo, join(root, 'missing'))).toEqual([]);
  });

  it('reads a transcript as app events without sidechains or noise', async () => {
    const file = fixture(tmpDir(), '/w');
    const bodies = await readTranscript(file, 'view');
    expect(bodies.map((b) => b.t)).toEqual(['message.user', 'message.assistant', 'tool.called', 'files.touched', 'tool.result', 'message.user']);
  });

  it('builds a bounded continuation prompt', () => {
    const p = buildContinuationPrompt([
      { t: 'message.user', sessionId: 's', text: 'Add heatmap', imageCount: 0 },
      { t: 'message.assistant', sessionId: 's', agentRef: 'main', text: 'Done: RiskHeatmap.tsx' },
      { t: 'tool.called', sessionId: 's', agentRef: 'main', toolUseId: 't', name: 'Edit', input: {} },
    ], 'Now add tests', 200);
    expect(p).toContain('Người dùng: Add heatmap');
    expect(p).toContain('Claude: Done: RiskHeatmap.tsx');
    expect(p.endsWith('Now add tests')).toBe(true);
    expect(buildContinuationPrompt([{ t: 'message.user', sessionId: 's', text: 'x'.repeat(5000), imageCount: 0 }], 'next', 300).length).toBeLessThan(600);
  });

  it('skips files it cannot read', async () => {
    const root = tmpDir(); const goodFile = fixture(root, '/work/a');
    const badDir = join(root, '-work-b');
    mkdirSync(badDir, { recursive: true });
    const badFile = join(badDir, 'c-2.jsonl');
    writeFileSync(badFile, JSON.stringify({ type: 'user', cwd: '/work/b', sessionId: 'c-2', message: { content: 'test' } }) + '\n');
    chmodSync(badFile, 0o000);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const repo = new Repo(openDb(':memory:'));
      const results = await scanHistory(repo, root);
      expect(results).toHaveLength(1);
      expect(results[0].projectRoot).toBe('/work/a');
      expect(warnSpy).toHaveBeenCalledWith('[history] skipping', badFile, expect.any(String));
    } finally {
      chmodSync(badFile, 0o644);
      warnSpy.mockRestore();
    }
  });

  it('readTranscript rejects for a missing file', async () => {
    await expect(readTranscript('/nope/x.jsonl', 's')).rejects.toThrow();
  });

  it('avoids re-parsing files with no cwd', async () => {
    const root = tmpDir();
    const projDir = join(root, 'proj');
    mkdirSync(projDir, { recursive: true });
    const file = join(projDir, 'nocwd.jsonl');
    writeFileSync(file, JSON.stringify({ type: 'user', message: { content: 'hi' } }) + '\n');
    const repo = new Repo(openDb(':memory:'));
    await scanHistory(repo, root);  // first scan: parses file, gets null, caches it
    chmodSync(file, 0o000);  // make unreadable
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await scanHistory(repo, root);  // second scan: should skip from cache, not try to open
      expect(warnSpy).not.toHaveBeenCalled();  // if cache worked, no warn about this file
    } finally {
      chmodSync(file, 0o644);
      warnSpy.mockRestore();
    }
  });
});

/** Real-shaped CLI transcript lines (CLI 2.1.x): a queued <task-notification> is stored as a `queue-operation` (enqueue, later remove)
 *  and — when absorbed mid-turn — as an `attachment` of type `queued_command`; only an idle delivery becomes a `user` line. */
const note = (taskId: string, toolUseId: string, ms = 1000, status = 'completed') =>
  `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<output-file>/private/tmp/claude-502/-w/c-1/tasks/${taskId}.output</output-file>\n<status>${status}</status>\n<summary>Agent "x" finished</summary>\n<note>A task-notification fires each time this agent stops with no live background children of its own.</note>\n<result>ok\n</result>\n<usage><subagent_tokens>10</subagent_tokens><tool_uses>2</tool_uses><duration_ms>${ms}</duration_ms></usage>\n</task-notification>`;
const enqueue = (content: string) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-09-30T02:46:28.168Z', sessionId: 'c-1', content });
const removed = (content: string) => ({ type: 'queue-operation', operation: 'remove', timestamp: '2026-09-30T02:46:29.168Z', sessionId: 'c-1', content, reason: 'absorbed_mid_turn' });
const queued = (prompt: string) => ({ parentUuid: 'p', isSidechain: false, type: 'attachment', uuid: 'u', timestamp: '2026-09-30T03:13:14.716Z', sessionId: 'c-1', cwd: '/w',
  attachment: { type: 'queued_command', prompt, source_uuid: 'x', commandMode: 'task-notification', origin: { kind: 'task-notification', producer: 'session-task' }, timestamp: '2026-09-30T03:13:14.716Z', usage: { totalTokens: 10, toolUses: 2, durationMs: 1000 } },
  rendered: [{ content: `<system-reminder>\n[SYSTEM NOTIFICATION - NOT USER INPUT]\n${prompt}\n</system-reminder>` }] });
const spawn = (id: string, background = true) => ({ type: 'assistant', cwd: '/w', sessionId: 'c-1', message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { description: id, subagent_type: 'general-purpose', prompt: '…', ...(background ? { run_in_background: true } : {}) } }] } });
const launched = (id: string, agentId: string) => ({ type: 'user', cwd: '/w', sessionId: 'c-1', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${agentId} (internal ID)` }] }] } });
function transcript(lines: unknown[]) {
  const file = join(tmpDir(), 'c-1.jsonl');
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}
const running = (bodies: { t: string; agentRef?: string }[]) => {
  const on = new Set<string>();
  for (const b of bodies) { if (b.t === 'agent.spawned') on.add(b.agentRef!); if (b.t === 'agent.finished') on.delete(b.agentRef!); }
  return [...on];
};

describe('history replay of queued task notifications', () => {
  it('a queue-operation enqueue line finishes the subagent it names (tool-use id)', async () => {
    const bodies = await readTranscript(transcript([spawn('toolu_A'), launched('toolu_A', 'aaa1'), enqueue(note('aaa1', 'toolu_A')), spawn('toolu_keep')]), 'h', 500, { live: true });
    expect(bodies.filter((b) => b.t === 'agent.finished')).toEqual([{ t: 'agent.finished', sessionId: 'h', agentRef: 'sub:toolu_A' }]);
    expect(running(bodies)).toEqual(['sub:toolu_keep']);
  });

  it('an attachment/queued_command line finishes the subagent (absorbed mid-turn: no user line follows)', async () => {
    const bodies = await readTranscript(transcript([spawn('toolu_A'), launched('toolu_A', 'aaa1'), queued(note('aaa1', 'toolu_A')), removed(note('aaa1', 'toolu_A'))]), 'h', 500, { live: true });
    expect(bodies.filter((b) => b.t === 'agent.finished')).toEqual([{ t: 'agent.finished', sessionId: 'h', agentRef: 'sub:toolu_A' }]);
    expect(bodies.some((b) => b.t === 'message.user')).toBe(false);
  });

  it('matches by task id (= agentId) and by the SendMessage id that resumed the agent', async () => {
    const send = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_send', name: 'SendMessage', input: { to: 'aaa1', message: 'fix it' } }] } };
    const sent = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_send', content: '{"success":true,"resumedAgentId":"aaa1"}' }] } };
    const byTask = `<task-notification>\n<task-id>aaa1</task-id>\n<status>completed</status>\n</task-notification>`;
    const bodies = await readTranscript(transcript([spawn('toolu_A'), launched('toolu_A', 'aaa1'), enqueue(byTask), send, sent, queued(note('aaa1', 'toolu_send', 2000))]), 'h', 500, { live: true });
    expect(bodies.filter((b) => b.t === 'agent.spawned' || b.t === 'agent.finished').map((b) => b.t)).toEqual(['agent.spawned', 'agent.finished', 'agent.spawned', 'agent.finished']);
    expect(running(bodies)).toEqual([]);
  });

  it('one notification is applied once: its late copies (remove, attachment, user line) do not end a run resumed in between', async () => {
    const send = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_send', name: 'SendMessage', input: { to: 'aaa1', message: 'more' } }] } };
    const sent = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_send', content: '{"success":true,"resumedAgentId":"aaa1"}' }] } };
    const n = note('aaa1', 'toolu_A');
    const bodies = await readTranscript(transcript([spawn('toolu_A'), launched('toolu_A', 'aaa1'), enqueue(n), send, sent, queued(n), removed(n),
      { type: 'user', message: { role: 'user', content: n } }]), 'h', 500, { live: true });
    expect(running(bodies)).toEqual(['sub:toolu_A']);
  });

  it('ignores other queued commands and attachments', async () => {
    const bodies = await readTranscript(transcript([spawn('toolu_A'), launched('toolu_A', 'aaa1'),
      enqueue('please also fix the tests'), queued('a queued user prompt'), { type: 'attachment', attachment: { type: 'edited_text_file', filename: '/x', snippet: note('aaa1', 'toolu_A') } },
      { type: 'queue-operation', operation: 'dequeue' }]), 'h', 500, { live: true });
    expect(bodies.some((b) => b.t === 'agent.finished')).toBe(false);
  });

  it('at the end of a past transcript nothing is left running; a live session keeps its running subagents', async () => {
    const lines = [spawn('toolu_A'), launched('toolu_A', 'aaa1'), spawn('toolu_fg', false)];
    const past = await readTranscript(transcript(lines), 'h');
    expect(running(past)).toEqual([]);
    expect(past.slice(-2)).toEqual([{ t: 'agent.finished', sessionId: 'h', agentRef: 'sub:toolu_A' }, { t: 'agent.finished', sessionId: 'h', agentRef: 'sub:toolu_fg' }]);
    expect(running(await readTranscript(transcript(lines), 'h', 500, { live: true }))).toEqual(['sub:toolu_A', 'sub:toolu_fg']);
  });
});
