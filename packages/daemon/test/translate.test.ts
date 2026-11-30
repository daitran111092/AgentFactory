import { describe, it, expect } from 'vitest';
import { StreamTranslator, summarize, isNoiseText } from '../src/runner/translate.ts';

describe('StreamTranslator', () => {
  it('maps init to session.claudeId', () => {
    const tr = new StreamTranslator('s');
    expect(tr.translate({ type: 'system', subtype: 'init', session_id: 'c-1' })).toEqual([{ t: 'session.claudeId', sessionId: 's', claudeSessionId: 'c-1' }]);
  });

  it('reports the MCP servers from init without the factory bridge, only when they change', () => {
    const tr = new StreamTranslator('s');
    const init = (mcp_servers: unknown) => ({ type: 'system', subtype: 'init', session_id: 'c-1', mcp_servers } as any);
    expect(tr.translate(init([{ name: 'factory', status: 'connected' }]))).toEqual([{ t: 'session.claudeId', sessionId: 's', claudeSessionId: 'c-1' }]);
    const servers = [{ name: 'jira', status: 'connected' }, { name: 'docs', status: 'failed' }];
    expect(tr.translate(init([{ name: 'factory', status: 'connected', source: 'dynamic' }, ...servers.map((x) => ({ ...x, source: 'dynamic' }))])))
      .toContainEqual({ t: 'session.mcp', sessionId: 's', servers });
    expect(tr.translate(init([{ name: 'factory', status: 'connected' }, ...servers])).map((e) => e.t)).toEqual(['session.claudeId']);
    expect(tr.translate(init([{ name: 'jira', status: 'needs-auth' }, { name: 42 }])))
      .toContainEqual({ t: 'session.mcp', sessionId: 's', servers: [{ name: 'jira', status: 'needs-auth' }] });
  });

  it('flags the CLI synthetic auth-failure line on the main thread only', () => {
    const syn = (text: string, extra: object = {}, parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent, isApiErrorMessage: true, error: 'authentication_failed',
      message: { model: '<synthetic>', content: [{ type: 'text', text }], usage: { input_tokens: 0, output_tokens: 0 } }, ...extra } as any);
    const failed = (l: any) => new StreamTranslator('s').translate(l).filter((e) => e.t === 'session.authFailed');
    expect(failed(syn('Not logged in · Please run /login'))).toEqual([{ t: 'session.authFailed', sessionId: 's' }]);
    expect(failed(syn('Not logged in · Please run /login', { error: undefined }))).toHaveLength(1);       // phrase alone is enough
    expect(failed(syn('whatever', { error: 'authentication_failed' }))).toHaveLength(1);                 // error code alone is enough
    expect(failed(syn('API Error: 401 {"type":"authentication_error"}', { error: undefined }))).toHaveLength(1);
    expect(failed(syn('Not logged in · Please run /login', {}, 'tu1'))).toHaveLength(0);                 // subagent
    expect(failed(syn('5-hour limit reached · resets 3am', { error: 'rate_limit' }))).toHaveLength(0);   // unrelated synthetic error
  });

  it('does not flag a real-model reply that merely mentions auth errors', () => {
    const real = (text: string) => ({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text }] } } as any);
    const failed = (t: string) => new StreamTranslator('s').translate(real(t)).filter((e) => e.t === 'session.authFailed');
    expect(failed('Not logged in · Please run /login')).toHaveLength(0);
    expect(failed('Your app returns API Error: 401 when the token is stale. ' + 'x'.repeat(400))).toHaveLength(0);
    expect(failed('The server throws an authentication_error if the key is wrong.')).toHaveLength(0);
  });

  it('maps assistant text and tool_use, including touched files', () => {
    const tr = new StreamTranslator('s');
    const out = tr.translate({ type: 'assistant', parent_tool_use_id: null, message: { content: [
      { type: 'text', text: 'Reading.' },
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/p/a.ts' } },
      { type: 'text', text: '   ' },
    ] } });
    expect(out).toEqual([
      { t: 'message.assistant', sessionId: 's', agentRef: 'main', text: 'Reading.' },
      { t: 'tool.called', sessionId: 's', agentRef: 'main', toolUseId: 't1', name: 'Read', input: { file_path: '/p/a.ts' } },
      { t: 'files.touched', sessionId: 's', agentRef: 'main', paths: ['/p/a.ts'] },
    ]);
  });

  it('tracks subagents spawned with Task/Agent and attributes their messages', () => {
    const tr = new StreamTranslator('s');
    const spawn = tr.translate({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'task1', name: 'Agent', input: { description: 'Find usages', subagent_type: 'Explore', prompt: '…' } },
    ] } });
    expect(spawn[1]).toEqual({ t: 'agent.spawned', sessionId: 's', agentRef: 'sub:task1', parentRef: 'main', kind: 'Explore', description: 'Find usages' });

    const inner = tr.translate({ type: 'assistant', parent_tool_use_id: 'task1', message: { content: [
      { type: 'tool_use', id: 't9', name: 'Grep', input: { pattern: 'x' } },
    ] } });
    expect(inner[0]).toMatchObject({ t: 'tool.called', agentRef: 'sub:task1', toolUseId: 't9' });
    expect(tr.agentRefOf('t9')).toBe('sub:task1');
    expect(tr.agentRefOf('unknown')).toBe('main');

    const innerResult = tr.translate({ type: 'user', parent_tool_use_id: 'task1', message: { content: [{ type: 'tool_result', tool_use_id: 't9', content: 'match' }] } });
    expect(innerResult).toEqual([{ t: 'tool.result', sessionId: 's', agentRef: 'sub:task1', toolUseId: 't9', ok: true, summary: 'match' }]);

    const done = tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'task1', content: [{ type: 'text', text: 'found 3' }] }] } });
    expect(done).toEqual([
      { t: 'tool.result', sessionId: 's', agentRef: 'main', toolUseId: 'task1', ok: true, summary: 'found 3' },
      { t: 'agent.finished', sessionId: 's', agentRef: 'sub:task1' },
    ]);
  });

  it('a background subagent finishes on its task-notification, not on the launch result', () => {
    const tr = new StreamTranslator('s', { emitUserText: true });
    tr.translate({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'toolu_bg1', name: 'Agent', input: { description: 'Review', subagent_type: 'general-purpose', run_in_background: true, prompt: '…' } },
      { type: 'tool_use', id: 'toolu_bg2', name: 'Task', input: { description: 'Other', prompt: '…' } },
    ] } });
    const launched = tr.translate({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'toolu_bg1', content: [{ type: 'text', text: 'Async agent launched successfully.\nagentId: a1' }] },
      { type: 'tool_result', tool_use_id: 'toolu_bg2', content: [{ type: 'text', text: 'Async agent launched successfully.\nagentId: a2' }] },
    ] } });
    expect(launched.map((e) => e.t)).toEqual(['tool.result', 'tool.result']);

    const note = (id: string, status: string) => `<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n<summary>Agent "Review" completed</summary>\n</task-notification>`;
    expect(tr.translate({ type: 'user', message: { content: note('toolu_other', 'completed') } })).toEqual([]);
    expect(tr.translate({ type: 'user', message: { content: note('toolu_bg1', 'completed') } }))
      .toEqual([{ t: 'agent.finished', sessionId: 's', agentRef: 'sub:toolu_bg1' }]);
    expect(tr.translate({ type: 'user', message: { content: [{ type: 'text', text: note('toolu_bg2', 'failed') }] } }))
      .toEqual([{ t: 'agent.finished', sessionId: 's', agentRef: 'sub:toolu_bg2' }]);
    expect(tr.translate({ type: 'user', message: { content: note('toolu_bg1', 'completed') } })).toEqual([]);
  });

  it('a live (no user text) translator still ends background subagents on their notification', () => {
    const tr = new StreamTranslator('s');
    tr.translate({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'toolu_bg', name: 'Agent', input: { description: 'R', run_in_background: true } },
    ] } });
    expect(tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'Async agent launched successfully.' }] } }).map((e) => e.t)).toEqual(['tool.result']);
    expect(tr.translate({ type: 'user', message: { content: '<task-notification>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>killed</status>\n</task-notification>' } }))
      .toEqual([{ t: 'agent.finished', sessionId: 's', agentRef: 'sub:toolu_bg' }]);
  });

  it('a background subagent finishes on the CLI\'s system/task_notification line (no notification text in the stream)', () => {
    const tr = new StreamTranslator('s');
    tr.translate({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'toolu_bg', name: 'Agent', input: { description: 'TASK-107 search new item', run_in_background: true } },
    ] } });
    tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'Async agent launched successfully.\nagentId: a1ac058e6af27bebf' }] } });
    expect(tr.translate({ type: 'system', subtype: 'task_notification', tool_use_id: 'toolu_bash', status: 'completed' })).toEqual([]); // a background Bash
    expect(tr.translate({ type: 'system', subtype: 'task_notification', tool_use_id: 'toolu_bg', status: 'completed' }))
      .toEqual([{ t: 'agent.finished', sessionId: 's', agentRef: 'sub:toolu_bg' }]);
    expect(tr.translate({ type: 'system', subtype: 'task_notification', tool_use_id: 'toolu_bg', status: 'completed' })).toEqual([]); // fires again on a resume
  });

  describe('a subagent resumed by SendMessage (session f344504d shapes)', () => {
    const AGENT = 'toolu_01JTEno9AfR5ry4v8dnPWXsC', SEND = 'toolu_01PtHkVtSEw8mxtn7KbxBMhn', AID = 'ae387b0d126561564';
    const spawnSeen = (out: { t: string }[]) => out.filter((e) => e.t === 'agent.spawned');
    const setup = (background: boolean) => {
      const tr = new StreamTranslator('s');
      tr.translate({ type: 'assistant', message: { content: [
        { type: 'tool_use', id: AGENT, name: 'Agent', input: { description: 'Implement fix', subagent_type: 'general-purpose', ...(background ? { run_in_background: true } : {}), prompt: '…' } },
      ] } });
      tr.translate({ type: 'assistant', parent_tool_use_id: AGENT, message: { content: [{ type: 'tool_use', id: 'toolu_in1', name: 'Bash', input: { command: 'ls' } }] } });
      if (background) {
        tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: AGENT, content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${AID} (internal ID - do not mention to user. Use SendMessage with to: '${AID}' to continue this agent.)` }] }] } });
        expect(tr.translate({ type: 'system', subtype: 'task_notification', task_id: AID, tool_use_id: AGENT, status: 'completed' }))
          .toEqual([{ t: 'agent.finished', sessionId: 's', agentRef: `sub:${AGENT}` }]);
      } else {
        expect(tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: AGENT, content: [{ type: 'text', text: `Done.\nagentId: ${AID} (use SendMessage with to: '${AID}', summary: '<recap>' to continue this agent)` }] }] } }).map((e) => e.t))
          .toEqual(['tool.result', 'agent.finished']);
      }
      tr.translate({ type: 'assistant', message: { content: [{ type: 'tool_use', id: SEND, name: 'SendMessage', input: { to: AID, message: 'fix the review notes' } }] } });
      return tr;
    };
    const resumed = `{"success":true,"message":"Resuming agent ae387b0","resumedAgentId":"${AID}","pin":{"id":"${AID}","name":"${AID}","ref":"531260"}}`;

    it('the SendMessage result re-spawns the same ref once; its lines do not spawn it again', () => {
      const tr = setup(true);
      const out = tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: SEND, content: [{ type: 'text', text: resumed }] }] } });
      expect(spawnSeen(out)).toEqual([{ t: 'agent.spawned', sessionId: 's', agentRef: `sub:${AGENT}`, parentRef: 'main', kind: 'general-purpose', description: 'Implement fix' }]);
      const line = tr.translate({ type: 'assistant', parent_tool_use_id: AGENT, message: { content: [{ type: 'tool_use', id: 'toolu_in2', name: 'Edit', input: { file_path: '/p/a.ts' } }] } });
      expect(spawnSeen(line)).toEqual([]);
      expect(line[0]).toMatchObject({ t: 'tool.called', agentRef: `sub:${AGENT}` });
    });

    it('without a SendMessage to it, a late line of a finished subagent does not re-spawn it (fake-claude: Agent result, then its Grep)', () => {
      const tr = new StreamTranslator('s');
      tr.translate({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'task-1', name: 'Agent', input: { description: 'Find usages', subagent_type: 'Explore' } }] } });
      expect(tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'task-1', content: 'ok' }] } }).map((e) => e.t)).toEqual(['tool.result', 'agent.finished']);
      const late = tr.translate({ type: 'assistant', parent_tool_use_id: 'task-1', message: { content: [{ type: 'tool_use', id: 't-grep', name: 'Grep', input: { pattern: 'RiskScore' } }] } });
      expect(late.map((e) => e.t)).toEqual(['tool.called']);
      expect(late[0]).toMatchObject({ agentRef: 'sub:task-1' });
      // A SendMessage to someone else, or one that failed, changes nothing.
      tr.translate({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'send-x', name: 'SendMessage', input: { to: 'nobody', message: 'hi' } }] } });
      expect(spawnSeen(tr.translate({ type: 'assistant', parent_tool_use_id: 'task-1', message: { content: [{ type: 'text', text: 'more' }] } }))).toEqual([]);
    });

    it('a failed SendMessage does not let later lines re-spawn the agent', () => {
      const tr = setup(false);
      tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: SEND, is_error: true, content: 'No such agent' }] } });
      expect(spawnSeen(tr.translate({ type: 'assistant', parent_tool_use_id: AGENT, message: { content: [{ type: 'text', text: 'late' }] } }))).toEqual([]);
    });

    it('a line of the agent a pending SendMessage addresses re-spawns it (its result not seen yet), once', () => {
      const tr = setup(true);
      const first = tr.translate({ type: 'assistant', parent_tool_use_id: AGENT, message: { content: [{ type: 'tool_use', id: 'toolu_in2', name: 'Read', input: { file_path: '/p/a.ts' } }] } });
      expect(first[0]).toEqual({ t: 'agent.spawned', sessionId: 's', agentRef: `sub:${AGENT}`, parentRef: 'main', kind: 'general-purpose', description: 'Implement fix' });
      expect(first[1]).toMatchObject({ t: 'tool.called', agentRef: `sub:${AGENT}` });
      expect(spawnSeen(tr.translate({ type: 'user', parent_tool_use_id: AGENT, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_in2', content: 'x' }] } }))).toEqual([]);
      expect(spawnSeen(tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: SEND, content: [{ type: 'text', text: resumed }] }] } }))).toEqual([]);
    });

    for (const [name, line] of [
      ['system line with the SendMessage tool_use_id', { type: 'system', subtype: 'task_notification', task_id: AID, tool_use_id: SEND, status: 'completed' }],
      ['system line with the original tool_use_id', { type: 'system', subtype: 'task_notification', task_id: AID, tool_use_id: AGENT, status: 'completed' }],
      ['system line with only the task_id', { type: 'system', subtype: 'task_notification', task_id: AID, status: 'stopped' }],
      ['notification text with the SendMessage tool-use-id', { type: 'user', message: { content: `<task-notification>\n<task-id>${AID}</task-id>\n<tool-use-id>${SEND}</tool-use-id>\n<status>completed</status>\n<summary>Agent "Implement fix" finished</summary>\n</task-notification>` } }],
      ['notification text with only the task-id', { type: 'user', message: { content: `<task-notification>\n<task-id>${AID}</task-id>\n<status>stopped</status>\n</task-notification>` } }],
    ] as const) {
      it(`the resumed run ends on its next notification: ${name}`, () => {
        for (const background of [true, false]) {
          const tr = setup(background);
          tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: SEND, content: [{ type: 'text', text: resumed }] }] } });
          expect(tr.translate(line as any)).toEqual([{ t: 'agent.finished', sessionId: 's', agentRef: `sub:${AGENT}` }]);
          expect(tr.translate(line as any)).toEqual([]);
        }
      });
    }

    it('a SendMessage to an unknown agent or a failed one spawns nothing', () => {
      const tr = setup(true);
      expect(spawnSeen(tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: SEND, content: [{ type: 'text', text: resumed.replaceAll(AID, 'a000') }] }] } }))).toEqual([]);
      expect(spawnSeen(tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: SEND, content: '{"success":false,"message":"no such agent"}' }] } }))).toEqual([]);
    });
  });

  it('system/task_notification with status failed or killed also ends the background subagent', () => {
    for (const status of ['failed', 'killed', 'stopped']) {
      const tr = new StreamTranslator('s');
      tr.translate({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_bg', name: 'Agent', input: { description: 'R', run_in_background: true } }] } });
      tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'Async agent launched successfully.' }] } });
      expect(tr.translate({ type: 'system', subtype: 'task_notification', tool_use_id: 'toolu_bg', status })).toEqual([{ t: 'agent.finished', sessionId: 's', agentRef: 'sub:toolu_bg' }]);
    }
  });

  it('marks error tool results and maps result lines', () => {
    const tr = new StreamTranslator('s');
    expect(tr.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: 'denied' }] } })[0]).toMatchObject({ ok: false, summary: 'denied' });
    expect(tr.translate({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1200, total_cost_usd: 0.02, usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 7 } }))
      .toEqual([{ t: 'turn.finished', sessionId: 's', usage: { input: 10, output: 4, cacheRead: 7, cacheWrite: 0 }, costUsd: 0.02, durationMs: 1200, isError: false }]);
  });

  it('result line carries duration_api_ms as apiDurationMs when present', () => {
    const tr = new StreamTranslator('s');
    expect(tr.translate({ type: 'result', is_error: false, duration_ms: 9000, duration_api_ms: 4000, usage: { output_tokens: 200 } })[0])
      .toMatchObject({ t: 'turn.finished', durationMs: 9000, apiDurationMs: 4000 });
  });

  it('emits user text only when asked, skipping meta and command wrappers', () => {
    const live = new StreamTranslator('s');
    expect(live.translate({ type: 'user', message: { content: 'hello' } })).toEqual([]);
    const hist = new StreamTranslator('s', { emitUserText: true });
    expect(hist.translate({ type: 'user', message: { content: [{ type: 'text', text: 'hello' }, { type: 'image', source: {} }] } }))
      .toEqual([{ t: 'message.user', sessionId: 's', text: 'hello', imageCount: 1 }]);
    expect(hist.translate({ type: 'user', isMeta: true, message: { content: 'Caveat: …' } })).toEqual([]);
    expect(hist.translate({ type: 'user', message: { content: '<command-name>/clear</command-name>' } })).toEqual([]);
  });

  it('ignores unknown lines', () => {
    expect(new StreamTranslator('s').translate({ type: 'stream_event' })).toEqual([]);
  });
});

describe('helpers', () => {
  it('summarize truncates and flattens', () => {
    expect(summarize('x'.repeat(500), 10)).toBe('xxxxxxxxxx…');
    expect(summarize([{ type: 'text', text: 'a' }, { type: 'image' }])).toBe('a\n[image]');
    expect(summarize(undefined)).toBe('');
  });
  it('isNoiseText', () => {
    expect(isNoiseText('<system-reminder>x')).toBe(true);
    expect(isNoiseText('<local-command-stdout>')).toBe(true);
    expect(isNoiseText('<task-notification>\n<task-id>x</task-id>')).toBe(true);
    expect(isNoiseText('Fix the bug')).toBe(false);
  });

  describe('context / compact / clear', () => {
    it('main assistant usage -> session.context used = input + cache_creation + cache_read', () => {
      const tr = new StreamTranslator('s');
      const out = tr.translate({ type: 'assistant', message: { content: [], usage: { input_tokens: 2, cache_creation_input_tokens: 18134, cache_read_input_tokens: 11854 } } });
      expect(out).toContainEqual({ t: 'session.context', sessionId: 's', used: 29990, cached: 29988 });
    });
    it('assistant usage without any token field emits no session.context', () => {
      const tr = new StreamTranslator('s');
      expect(tr.translate({ type: 'assistant', message: { content: [], usage: {} } }).map((e) => e.t)).not.toContain('session.context');
      expect(tr.translate({ type: 'assistant', message: { content: [], usage: { input_tokens: 3 } } })).toContainEqual({ t: 'session.context', sessionId: 's', used: 3, cached: 0 });
    });
    it('subagent assistant usage emits no session.context', () => {
      const tr = new StreamTranslator('s');
      const out = tr.translate({ type: 'assistant', parent_tool_use_id: 't1', message: { content: [], usage: { input_tokens: 2, cache_creation_input_tokens: 5, cache_read_input_tokens: 5 } } });
      expect(out.map((e) => e.t)).not.toContain('session.context');
    });
    it('result modelUsage contextWindow -> session.context window (max of models)', () => {
      const tr = new StreamTranslator('s');
      expect(tr.translate({ type: 'result', modelUsage: { 'claude-haiku-5-5': { contextWindow: 1000000 } } })).toContainEqual({ t: 'session.context', sessionId: 's', window: 1000000 });
      expect(tr.translate({ type: 'result', modelUsage: { a: { contextWindow: 200000 }, b: { contextWindow: 1000000 } } })).toContainEqual({ t: 'session.context', sessionId: 's', window: 1000000 });
    });
    it('compact_boundary -> session.compacted; conversation_reset -> session.cleared', () => {
      const tr = new StreamTranslator('s');
      expect(tr.translate({ type: 'system', subtype: 'compact_boundary' })).toEqual([{ t: 'session.compacted', sessionId: 's' }]);
      expect(tr.translate({ type: 'conversation_reset' })).toEqual([{ t: 'session.cleared', sessionId: 's' }]);
    });
    it('result usage cache_creation_input_tokens -> turn.finished usage.cacheWrite', () => {
      const tr = new StreamTranslator('s');
      const out = tr.translate({ type: 'result', usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } });
      expect(out.find((e) => e.t === 'turn.finished')).toMatchObject({ usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } });
    });
  });
});
