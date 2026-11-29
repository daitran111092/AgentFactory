import { describe, it, expect } from 'vitest';
import type { AppEvent, AppEventBody } from '@af/shared';
import { backlogRefsOf, nextShellCwd, parseBacklog, todosOf } from '../../src/workflow/line-sources.ts';

let seq = 0;
const ev = (b: AppEventBody): AppEvent => ({ ...b, seq: ++seq, at: `2026-09-30T10:00:${String(seq % 60).padStart(2, '0')}Z` } as AppEvent);
const tool = (name: string, input: Record<string, unknown>) => ev({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: `t${seq}`, name, input });

describe('nextShellCwd', () => {
  it('follows every top-level cd in order, ignores ~ / $VAR, subshells and heredoc bodies', () => {
    expect(nextShellCwd('cd /r/agent-factory && cat x', '/r')).toBe('/r/agent-factory');
    expect(nextShellCwd('cd packages/ui; pnpm test', '/r/af')).toBe('/r/af/packages/ui');
    expect(nextShellCwd('cd ~/x && ls', '/r')).toBe('/r');
    expect(nextShellCwd('ls && cd /tmp', '/r')).toBe('/tmp');
    expect(nextShellCwd('cd /home/u/mem 2>/dev/null && ls', '/r')).toBe('/home/u/mem');
    expect(nextShellCwd('cd "/r/a b" >/dev/null 2>&1; ls', '/r')).toBe('/r/a b');
    expect(nextShellCwd('cd /x > out.txt extra && ls', '/r')).toBe('/r');
    expect(nextShellCwd('gh pr view 1; cd "/r/a b" && git checkout -b x', '/r')).toBe('/r/a b');
    expect(nextShellCwd('(cd /tmp && ls) && echo "cd /x"', '/r')).toBe('/r');
    expect(nextShellCwd("cat > f <<'EOF'\ncd /tmp\nEOF", '/r')).toBe('/r');
  });
});

describe('todosOf', () => {
  it('TodoWrite: latest snapshot per segment; TaskCreate/TaskUpdate by creation order', () => {
    const seg = () => 1;
    const events = [
      tool('TodoWrite', { todos: [{ content: 'Read code', status: 'completed' }, { content: 'Write test', status: 'in_progress' }] }),
      tool('TodoWrite', { todos: [{ content: 'Read code', status: 'completed' }, { content: 'Write test', status: 'completed' }, { content: 'Fix bug', status: 'pending' }] }),
      tool('TaskCreate', { subject: 'Ship it' }),
      tool('TaskCreate', { subject: 'Drop me' }),
      tool('TaskUpdate', { taskId: '1', status: 'in_progress' }),
      tool('TaskUpdate', { taskId: '2', status: 'deleted' }),
    ];
    expect(todosOf(events, seg).map((t) => `${t.key}|${t.title}|${t.status}`)).toEqual([
      'todo:1:0|Read code|completed', 'todo:1:1|Write test|completed', 'todo:1:2|Fix bug|pending', 'task:1|Ship it|in_progress',
    ]);
  });
});

describe('parseBacklog', () => {
  const md = [
    '# Backlog: ui-polish', '', '## 🔥 Now', '- Fix the sidebar', '', '## 📋 Ready', '- [ ] Add chip → [plan](docs/plans/x.md)',
    '## 📥 Inbox', '- Rename input chưa autofocus', '  more detail on the next line', '- Second inbox item _(note)_',
    '## ✅ Done', '- ✅ Rename input chưa autofocus _(user xác nhận)_ → commit c83d755', '- ✅ Old thing',
  ].join('\n');
  it('sections, multi-line items, commit sha', () => {
    expect(parseBacklog(md).map((b) => `${b.section}|${b.text}|${b.commit ?? ''}`)).toEqual([
      'now|Fix the sidebar|', 'ready|Add chip|', 'inbox|Rename input chưa autofocus|', 'inbox|Second inbox item|',
      'done|Rename input chưa autofocus|c83d755', 'done|Old thing|',
    ]);
  });
  it('the key survives the move Inbox → Done', () => {
    const items = parseBacklog(md);
    expect(items.find((b) => b.section === 'inbox')!.key).toBe(items.find((b) => b.section === 'done')!.key);
  });
});

describe('parseBacklog markers', () => {
  it('strips the marker from text/key and returns it', () => {
    const [a, b] = parseBacklog('## Now\n- Fix sidebar <!-- af:abc123 -->\n- Plain one');
    expect(a).toMatchObject({ text: 'Fix sidebar', key: 'fix sidebar', marker: 'abc123' });
    expect(b!.marker).toBeNull();
  });
});

describe('backlogRefsOf', () => {
  it('Read/Edit paths and Bash tokens (resolved via tracked shell cwd); README / outside cwd ignored', () => {
    const events = [
      tool('Bash', { command: 'cd /r/agent-factory && cat .backlogs/ui-polish.md && git status' }),
      tool('Bash', { command: "python3 - <<'EOF'\np='.backlogs/bugs.md'\nEOF" }),
      tool('Read', { file_path: '/r/web/.backlogs/ux-fixes.md' }),
      tool('Read', { file_path: '/r/agent-factory/.backlogs/README.md' }),
      tool('Read', { file_path: '/other/.backlogs/x.md' }),
    ];
    expect([...backlogRefsOf(events, '/r').keys()]).toEqual([
      '/r/agent-factory/.backlogs/ui-polish.md', '/r/agent-factory/.backlogs/bugs.md', '/r/web/.backlogs/ux-fixes.md',
    ]);
  });

  it('skips candidates containing ":" (unit ids like bl:/r/.backlogs/a.md in code)', () => {
    const events = [tool('Bash', { command: "cd /r && cat > t.test.ts <<'EOF'\nexpect(u('bl:/r/.backlogs/a.md')).toBe(1);\nEOF" })];
    expect([...backlogRefsOf(events, '/r').keys()]).toEqual([]);
  });
});

describe('fix round 1', () => {
  const real = '- ✅ Rename input chưa autofocus _(user xác nhận: rename session OK; lỗi thật là project box trên Map không rename được → thêm ProjectDialog)_ → commit c83d755';
  it('note containing an arrow does not break the key; commit still found', () => {
    const items = parseBacklog(['## 📥 Inbox', '- Rename input chưa autofocus', '## ✅ Done', real].join('\n'));
    expect(items.map((i) => i.text)).toEqual(['Rename input chưa autofocus', 'Rename input chưa autofocus']);
    expect(items[0]!.key).toBe(items[1]!.key);
    expect(items[1]!.commit).toBe('c83d755');
  });
  it('mid-line arrows survive; trailing arrow tails are stripped', () => {
    const items = parseBacklog(['## 📋 Ready',
      '- WorkflowTask state machine: `queued → in-slot → done / parked`, persist DB',
      '- curve belt (Reviewer→Fixer→Implementer)',
      '- Thing → [plan](a.md) → commit abc1234'].join('\n'));
    expect(items.map((i) => i.text)).toEqual([
      'WorkflowTask state machine: `queued → in-slot → done / parked`, persist DB', 'curve belt (Reviewer→Fixer→Implementer)', 'Thing']);
  });
  it('headings: word boundaries, only ## sets the section, ### ignored', () => {
    const items = parseBacklog(['## Known issues', '- skipped', '## Now', '- a', '### Sub ready', '- b', '## Done', '- c'].join('\n'));
    expect(items.map((i) => `${i.section}|${i.text}`)).toEqual(['now|a', 'now|b', 'done|c']);
  });
  it('strips any leading emoji run', () => {
    expect(parseBacklog('## Now\n- 🚧 Wip item\n- ✅️ ⭐ Star').map((i) => i.text)).toEqual(['Wip item', 'Star']);
  });
  it('duplicate keys get #2, #3 suffixes', () => {
    expect(parseBacklog('## Inbox\n- Same\n- Same\n- Same').map((i) => i.key)).toEqual(['same', 'same#2', 'same#3']);
  });
  it('cd - ignored', () => {
    expect(nextShellCwd('cd - && x', '/r')).toBe('/r');
  });
  it('backlog tokens with ~, $ or * ignored', () => {
    const events = [tool('Bash', { command: 'cat ~/.backlogs/a.md $HOME/.backlogs/b.md /r/.backlogs/*.md /r/.backlogs/ok.md' })];
    expect([...backlogRefsOf(events, '/r').keys()]).toEqual(['/r/.backlogs/ok.md']);
  });

  it('parseBacklog flags ticked items', () => {
    const items = parseBacklog('## 🔥 Now\n- [x] done here <!-- af:aaaaaa -->\n- [ ] still open\n- plain bullet\n');
    expect(items.map((x) => x.checked ?? false)).toEqual([true, false, false]);
  });
});
