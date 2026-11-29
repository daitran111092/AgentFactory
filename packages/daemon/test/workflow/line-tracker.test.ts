import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEvent, AppEventBody, SessionDTO } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { LineTracker } from '../../src/workflow/line-tracker.ts';
import { tmpDir } from '../helpers.ts';

let root: string, repo: Repo, bus: EventBus, published: AppEvent[], watchers: Map<string, () => void>, t: LineTracker;
const session = (id = 's1', over: Partial<SessionDTO> = {}): SessionDTO => ({
  id, projectId: repo.upsertProject(root).id, sliceId: null, cwd: root, claudeSessionId: null, runner: 'cli', state: 'running', title: 't',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over,
});
const tool = (name: string, input: Record<string, unknown>, sessionId = 's1'): AppEventBody =>
  ({ t: 'tool.called', sessionId, agentRef: 'main', toolUseId: `t${Math.random()}`, name, input });
const lines = () => published.filter((e) => e.t === 'line.updated') as Extract<AppEvent, { t: 'line.updated' }>[];
let nextId: () => string, onNewId: (() => void) | null;
const make = () => new LineTracker({ repo, bus, debounceMs: 0, watch: (dir, cb) => { watchers.set(dir, cb); return () => watchers.delete(dir); },
  newUnitId: () => { onNewId?.(); return nextId(); } });
const specPath = () => join(root, 'docs', 'specs', 'a.md');
const planPath = () => join(root, 'docs', 'plans', 'a.md');
const ledgerDir = () => join(root, '.superpowers', 'sdd', 'a');
function writeDocs() {
  mkdirSync(join(root, 'docs', 'specs'), { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(specPath(), '# A spec\n');
  writeFileSync(planPath(), '# A plan\n**Spec:** docs/specs/a.md\n\n### Task 1: One\n');
}
function writeLedger(body: string) {
  mkdirSync(ledgerDir(), { recursive: true });
  writeFileSync(join(ledgerDir(), 'progress.md'), `# SDD ledger — plan: docs/plans/a.md\n\n${body}`);
}

beforeEach(() => {
  root = tmpDir('af-line-');
  repo = new Repo(openDb(':memory:'));
  bus = new EventBus(repo);
  published = [];
  bus.subscribe((e) => published.push(e));
  watchers = new Map();
  let n = 0; nextId = () => `u${String(n++).padStart(5, '0')}`; onNewId = null;
  repo.insertSession(session());
  t = make();
  t.start();
});
afterEach(() => { t.stop(); rmSync(root, { recursive: true, force: true }); });

describe('LineTracker line.updated pruning', () => {
  it('keeps only the latest line.updated row per session', () => {
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 });
    t.flush();
    bus.publish(tool('Skill', { skill: 'superpowers:brainstorming', args: 'A' }));
    t.flush();
    expect(lines()).toHaveLength(2);
    const rows = repo.eventsForSession('s1').filter((e) => e.t === 'line.updated');
    expect(rows).toHaveLength(1);
    expect(rows[0].seq).toBe(lines()[1].seq);
  });

  it('report mode: titles from the reported spec/plan, SDD ledgers neither read nor watched', () => {
    writeDocs();
    writeLedger('Task 1: complete\n');
    bus.publish(tool('Bash', { command: 'bash scripts/sdd-workspace docs/plans/a.md' }));
    bus.publish({ t: 'line.reported', sessionId: 's1', tool: 'step', input: { step: 'plan', spec: specPath(), plan: planPath(), title: 'R', new: true } });
    t.flush();
    const l = t.get('s1')!;
    expect(l.units.map((u) => `${u.id}@${u.station}:${u.title}`)).toEqual(['idea:W1@brainstorm:R', 'spec:W1@spec:A spec', 'plan:W1@planned:A plan']);
    expect(watchers.has(ledgerDir())).toBe(false);
  });

  it('report mode: a spec in a linked worktree of the repo is read; one in an unrelated dir is not', () => {
    mkdirSync(join(root, '.git', 'worktrees', 'wt'), { recursive: true });
    const wt = `${root}-wt`, other = `${root}-other`;
    for (const [dir, gitdir] of [[wt, join(root, '.git', 'worktrees', 'wt')], [other, '/elsewhere/.git/worktrees/x']]) {
      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, '.git'), `gitdir: ${gitdir}\n`);
      writeFileSync(join(dir, 'docs', 'intent.md'), '# UNIT-07 Metric Catalog\n');
    }
    bus.publish({ t: 'line.reported', sessionId: 's1', tool: 'step', input: { step: 'spec', spec: join(wt, 'docs', 'intent.md'), title: 'A', new: true } });
    bus.publish({ t: 'line.reported', sessionId: 's1', tool: 'step', input: { step: 'spec', spec: join(other, 'docs', 'intent.md'), title: 'B', new: true } });
    t.flush();
    expect(t.get('s1')!.units.filter((u) => u.kind === 'spec').map((u) => u.title)).toEqual(['UNIT-07 Metric Catalog', 'docs/intent']);
    rmSync(wt, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });
});

describe('LineTracker', () => {
  it('every session gets a line on its first relevant event', () => {
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 });
    t.flush();
    expect(t.get('s1')!.units.map((u) => u.id)).toEqual(['idea:0']);
    expect(lines()).toHaveLength(1);
    expect(repo.listLines()).toHaveLength(1);
  });

  it('reads spec/plan files the session wrote; ledger attaches and is watched', () => {
    writeDocs();
    bus.publish(tool('Skill', { skill: 'superpowers:brainstorming', args: 'A' }));
    bus.publish(tool('Write', { file_path: specPath() }));
    bus.publish(tool('Write', { file_path: planPath() }));
    t.flush();
    expect(t.get('s1')!.units.map((u) => `${u.kind}:${u.title}`)).toEqual(['idea:A', 'spec:A spec', 'plan:A plan']);
    writeLedger('Task 1: dispatched implementer\n');
    bus.publish(tool('Bash', { command: 'bash scripts/sdd-workspace docs/plans/a.md' }));
    t.flush();
    expect(t.get('s1')!.units.find((u) => u.kind === 'task')).toMatchObject({ station: 'implement' });
    expect(watchers.has(ledgerDir())).toBe(true);
    writeLedger('Task 1: complete\n');
    watchers.get(ledgerDir())!();
    t.flush();
    expect(t.get('s1')!.units.find((u) => u.kind === 'rocket')).toMatchObject({ station: 'final' });
  });

  it('files outside cwd are never read', () => {
    bus.publish(tool('Write', { file_path: '/etc/docs/specs/x.md' }));
    t.flush();
    expect(t.get('s1')!.units.find((u) => u.kind === 'spec')!.title).toBe('x');
  });

  it('reads a spec written in a linked worktree of the cwd repo (sibling dir), not in an unrelated repo', () => {
    mkdirSync(join(root, '.git', 'worktrees', 'wt'), { recursive: true });
    const wt = `${root}-wt`, other = `${root}-other`;
    for (const [dir, gitdir] of [[wt, join(root, '.git', 'worktrees', 'wt')], [other, '/elsewhere/.git/worktrees/x']]) {
      mkdirSync(join(dir, 'aidlc-docs', 'construction', 'UNIT-07'), { recursive: true });
      writeFileSync(join(dir, '.git'), `gitdir: ${gitdir}\n`);
      writeFileSync(join(dir, 'aidlc-docs', 'construction', 'UNIT-07', 'intent.md'), '# UNIT-07 Metric Catalog\n');
    }
    bus.publish(tool('Write', { file_path: join(wt, 'aidlc-docs', 'construction', 'UNIT-07', 'intent.md') }));
    bus.publish(tool('Write', { file_path: join(other, 'aidlc-docs', 'construction', 'UNIT-07', 'intent.md') }));
    t.flush();
    expect(t.get('s1')!.units.filter((u) => u.kind === 'spec').map((u) => u.title)).toEqual(['UNIT-07 Metric Catalog', 'intent']);
    rmSync(wt, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });

  it('ledger removed after being read: tasks survive from the previous line', () => {
    writeDocs();
    writeLedger('Task 1: complete\n');
    bus.publish(tool('Write', { file_path: planPath() }));
    bus.publish(tool('Bash', { command: 'echo "Task 1: dispatched" >> .superpowers/sdd/a/progress.md' }));
    t.flush();
    rmSync(ledgerDir(), { recursive: true });
    watchers.get(ledgerDir())!();
    t.flush();
    expect(t.get('s1')!.units.find((u) => u.kind === 'rocket')).toMatchObject({ total: 1, doneCount: 1 });
    expect(watchers.has(ledgerDir())).toBe(false);
  });

  it('restart keeps delivered rocket', () => {
    writeDocs();
    writeLedger('Task 1: complete\n');
    repo.insertEvent(tool('Write', { file_path: planPath() }), new Date().toISOString());
    repo.insertEvent(tool('Bash', { command: 'echo "Task 1: dispatched" >> .superpowers/sdd/a/progress.md' }), new Date().toISOString());
    repo.insertEvent(tool('Bash', { command: 'pnpm release:local' }), new Date().toISOString());
    t.stop();
    const t2 = make(); t2.start();
    expect(t2.get('s1')!.units.find((u) => u.kind === 'rocket')).toMatchObject({ outcome: 'released' });
    t2.stop();
    rmSync(ledgerDir(), { recursive: true });
    const t3 = make(); t3.start();
    expect(t3.get('s1')!.units.find((u) => u.kind === 'rocket')).toMatchObject({ outcome: 'released', total: 1 });
    t3.stop();
  });

  it('GET line computes lazily for sessions outside the boot window', () => {
    const old = '2026-01-01T00:00:00Z';
    repo.insertSession(session('old', { updatedAt: old, createdAt: old }));
    repo.insertEvent({ t: 'message.user', sessionId: 'old', text: 'hi', imageCount: 0 }, old);
    t.stop(); const t2 = make(); t2.start();
    expect(t2.get('old')).toBeUndefined();
    expect(t2.ensure('old')!.units.map((u) => u.id)).toEqual(['idea:0']);
    t2.stop();
  });

  it('session.removed → line.removed; own line.* events are ignored', () => {
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 });
    t.flush();
    const n = lines().length;
    t.flush();
    expect(lines().length).toBe(n);
    bus.publish({ t: 'session.removed', sessionId: 's1', projectId: 'p' });
    expect(t.get('s1')).toBeUndefined();
    expect(published.some((e) => e.t === 'line.removed')).toBe(true);
  });

  it('ensure() always yields a line, even for a session with no events', () => {
    expect(t.get('s1')).toBeUndefined();
    expect(t.ensure('s1')!.units.map((u) => u.id)).toEqual(['idea:0']);
  });

  it('a watcher callback after stop() does not recompute or publish', () => {
    writeDocs();
    writeLedger('Task 1: dispatched implementer\n');
    bus.publish(tool('Bash', { command: 'echo "Task 1: dispatched" >> .superpowers/sdd/a/progress.md' }));
    t.flush();
    const cb = watchers.get(ledgerDir())!;
    t.stop();
    const n = published.length;
    writeLedger('Task 1: complete\n');
    cb();
    t.flush();
    expect(published.length).toBe(n);
  });
});

describe('LineTracker · Bash-written specs', () => {
  it('reads a spec written through a Bash heredoc', () => {
    mkdirSync(join(root, 'docs', 'specs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'specs', 'b.md'), '# B spec from bash\n');
    bus.publish(tool('Skill', { skill: 'superpowers:brainstorming', args: 'B' }));
    bus.publish(tool('Bash', { command: `cd ${root} && cat > docs/specs/b.md <<'EOF'\n# B spec from bash\nEOF` }));
    t.flush();
    expect(t.get('s1')!.units.find((u) => u.kind === 'spec')).toMatchObject({ title: 'B spec from bash' });
  });
});

describe('LineTracker · backlogs', () => {
  it('reads a touched backlog inside cwd and recomputes when it changes', () => {
    const dir = join(root, 'af', '.backlogs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ui.md'), '## 📥 Inbox\n- First idea\n');
    bus.publish(tool('Bash', { command: `cd ${join(root, 'af')} && cat .backlogs/ui.md` }));
    t.flush();
    expect(t.get('s1')!.units.filter((u) => u.id.startsWith('bl:')).map((u) => u.title)).toEqual(['First idea']);
    expect(watchers.has(dir)).toBe(true);
    writeFileSync(join(dir, 'ui.md'), '## 📥 Inbox\n- First idea\n- Second idea\n');
    watchers.get(dir)!();
    t.flush();
    expect(t.get('s1')!.units.filter((u) => u.id.startsWith('bl:')).map((u) => u.title)).toEqual(['First idea', 'Second idea']);
  });
  it('picks up a rewrite that keeps the same mtime (cache keyed on mtime and size)', () => {
    const dir = join(root, 'af', '.backlogs');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'ui.md');
    writeFileSync(f, '## 📥 Inbox\n- First idea\n');
    utimesSync(f, 1_700_000_000, 1_700_000_000);
    const st = statSync(f);
    bus.publish(tool('Read', { file_path: f }));
    t.flush();
    writeFileSync(f, '## 📥 Inbox\n- First idea\n- Second idea\n');
    utimesSync(f, 1_700_000_000, 1_700_000_000);
    expect(statSync(f).mtimeMs).toBe(st.mtimeMs);
    watchers.get(dir)!();
    t.flush();
    expect(t.get('s1')!.units.filter((u) => u.id.startsWith('bl:')).map((u) => u.title)).toEqual(['First idea', 'Second idea']);
  });
});

describe('LineTracker · work-unit ids', () => {
  beforeEach(() => { repo.updateSession('s1', { state: 'idle' }); });
  const bl = () => t.get('s1')!.units.filter((u) => u.id.startsWith('bl:'));
  const setup = (md: string) => {
    const dir = join(root, 'af', '.backlogs');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'ui.md');
    writeFileSync(f, md);
    bus.publish(tool('Read', { file_path: f }));
    return { dir, f };
  };

  it('writes the missing markers once; the watcher recompute writes nothing', () => {
    const { dir, f } = setup('# ui\n\n## 📥 Inbox\n- First idea\n  more\n- Second thing <!-- af:keep01 -->\n\n## 🔥 Now\n- Working item\n');
    t.flush();
    expect(readFileSync(f, 'utf8')).toBe('# ui\n\n## 📥 Inbox\n- First idea <!-- af:u00001 -->\n  more\n- Second thing <!-- af:keep01 -->\n\n## 🔥 Now\n- Working item <!-- af:u00000 -->\n');
    expect(bl().map((u) => `${u.id}|${u.title}`)).toEqual(['bl:u00001|First idea', 'bl:keep01|Second thing', 'bl:u00000|Working item']);
    utimesSync(f, 1_700_000_000, 1_700_000_000);
    const before = statSync(f).mtimeMs;
    watchers.get(dir)!();
    t.flush();
    expect(statSync(f).mtimeMs).toBe(before);
    expect(bl().map((u) => u.id)).toEqual(['bl:u00001', 'bl:keep01', 'bl:u00000']);
  });

  it('ids are stable across recomputes and a tracker restart (DB)', () => {
    const { dir } = setup('## 📥 Inbox\n- Alpha feature for sidebar\n- Beta export button\n');
    t.flush();
    const ids = bl().map((u) => u.id);
    watchers.get(dir)!();
    t.flush();
    expect(bl().map((u) => u.id)).toEqual(ids);
    expect(repo.listWorkUnits(join(dir, 'ui.md')).map((k) => `bl:${k.id}`).sort()).toEqual([...ids].sort());
    t.stop();
    t = make(); t.start();
    expect(t.ensure('s1')!.units.filter((u) => u.id.startsWith('bl:')).map((u) => u.id)).toEqual(ids);
  });

  it('gone work units: the row of a deleted item stays in the DB and its subagent work stays owned, across recomputes and a restart', () => {
    const { dir, f } = setup('## 📥 Inbox\n- Alpha feature for sidebar\n- Beta export button\n\n## ✅ Done\n');
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'please run the alpha item now', imageCount: 0 } as AppEventBody);
    bus.publish({ t: 'agent.spawned', sessionId: 's1', agentRef: 'sub:a', parentRef: 'main', kind: 'general-purpose', description: 'Alpha feature sidebar' } as AppEventBody);
    bus.publish({ t: 'tool.called', sessionId: 's1', agentRef: 'sub:a', toolUseId: 'w1', name: 'Write', input: { file_path: join(root, 'src', 'a.ts') } } as AppEventBody);
    bus.publish({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:a' } as AppEventBody);
    t.flush();
    const ids = bl().map((u) => u.id);
    expect(ids).toHaveLength(2);
    const generic = () => t.get('s1')!.units.filter((u) => !u.id.startsWith('bl:')).map((u) => u.id);
    expect(generic()).toEqual([]);
    // The session deletes the Alpha line (its work shipped under another name): the row and its text stay.
    writeFileSync(f, readFileSync(f, 'utf8').replace(/^- Alpha.*\n/m, ''));
    watchers.get(dir)!();
    t.flush();
    expect(bl().map((u) => u.id)).toEqual([ids[1]]);
    expect(generic()).toEqual([]);
    const rows = () => repo.listWorkUnits(f).map((k) => `bl:${k.id}|${k.text}`).sort();
    expect(rows()).toEqual([`${ids[0]}|Alpha feature for sidebar`, `${ids[1]}|Beta export button`].sort());
    watchers.get(dir)!();
    t.flush();
    t.stop();
    t = make(); t.start();
    expect(t.ensure('s1')!.units.map((u) => u.id)).toEqual([ids[1]]);
    expect(rows()).toHaveLength(2);
  });

  it('gone work units expire: only a session that was alive while the item was still in the file keeps it as a candidate', () => {
    // Own clock: work_units.last_seen and the events' / sessions' times come from it.
    t.stop();
    let clock = Date.parse('2026-10-01T10:00:00Z');
    const iso = () => new Date(clock).toISOString();
    repo = new Repo(openDb(':memory:'), iso);
    bus = new EventBus(repo, iso);
    const mk = (id: string) => { repo.insertSession(session(id, { state: 'idle', createdAt: iso(), updatedAt: iso() })); };
    mk('s1');
    t = new LineTracker({ repo, bus, debounceMs: 0, now: () => clock, newUnitId: () => nextId(),
      watch: (dir, cb) => { watchers.set(dir, cb); return () => watchers.delete(dir); } });
    t.start();
    const { dir, f } = setup('## 📥 Inbox\n- Alpha feature for sidebar\n- Beta export button\n\n## ✅ Done\n');
    t.flush();                                                       // 10:00 — s1 reads the file: both rows first seen
    const alphaWork = (sid: string) => {
      bus.publish({ ...tool('Read', { file_path: f }, sid) });
      bus.publish({ t: 'message.user', sessionId: sid, text: 'please run the alpha item now', imageCount: 0 } as AppEventBody);
      bus.publish({ t: 'agent.spawned', sessionId: sid, agentRef: 'sub:a', parentRef: 'main', kind: 'general-purpose', description: 'Alpha feature sidebar' } as AppEventBody);
      bus.publish({ t: 'tool.called', sessionId: sid, agentRef: 'sub:a', toolUseId: `w${sid}`, name: 'Write', input: { file_path: join(root, 'src', 'a.ts') } } as AppEventBody);
      bus.publish({ t: 'agent.finished', sessionId: sid, agentRef: 'sub:a' } as AppEventBody);
      t.flush();
    };
    const generic = (sid: string) => t.ensure(sid)!.units.filter((u) => !u.id.startsWith('bl:')).map((u) => u.id);
    const lastSeen = () => Object.fromEntries(repo.listWorkUnits(f).map((k) => [k.text.split(' ')[0], k.lastSeen]));

    clock = Date.parse('2026-10-01T11:00:00Z');                      // s2 starts an hour later; the file has not changed since 10:00
    mk('s2');
    alphaWork('s2');
    expect(generic('s2')).toEqual([]);
    clock = Date.parse('2026-10-01T12:00:00Z');                      // the Alpha line is deleted while s2 is alive
    writeFileSync(f, readFileSync(f, 'utf8').replace(/^- Alpha.*\n/m, ''));
    watchers.get(dir)!();
    t.flush();
    expect(lastSeen()).toEqual({ Alpha: '2026-10-01T12:00:00.000Z', Beta: '2026-10-01T12:00:00.000Z' }); // Alpha: seen until its departure was read
    expect(generic('s2')).toEqual([]);                               // s2's subagent work is still the gone item's

    clock = Date.parse('2026-10-01T13:00:00Z');                      // s3 starts after Alpha left: the row is not its candidate
    mk('s3');
    alphaWork('s3');
    expect(lastSeen().Alpha).toBe('2026-10-01T12:00:00.000Z');       // a gone row is never refreshed
    expect(generic('s3')).toEqual(['idea:0', 'task:sub:a']);               // an unbound subagent: its own task
    expect(generic('s2')).toEqual([]);
    t.stop();
    t = new LineTracker({ repo, bus, debounceMs: 0, now: () => clock, newUnitId: () => nextId(), watch: (d, cb) => { watchers.set(d, cb); return () => watchers.delete(d); } });
    t.start();                                                       // restart: same answer from the DB
    expect(generic('s2')).toEqual([]);
    expect(generic('s3')).toEqual(['idea:0', 'task:sub:a']);               // an unbound subagent: its own task
  });

  it('a present item seen again is refreshed (at most once a minute) even when the file did not change', () => {
    t.stop();
    let clock = Date.parse('2026-10-01T10:00:00Z');
    const iso = () => new Date(clock).toISOString();
    repo = new Repo(openDb(':memory:'), iso);
    bus = new EventBus(repo, iso);
    repo.insertSession(session('s1', { state: 'idle', createdAt: iso(), updatedAt: iso() }));
    t = new LineTracker({ repo, bus, debounceMs: 0, now: () => clock, newUnitId: () => nextId(), watch: (d, cb) => { watchers.set(d, cb); return () => watchers.delete(d); } });
    t.start();
    const { dir, f } = setup('## 📥 Inbox\n- Alpha feature for sidebar\n');
    t.flush();
    const seen = () => repo.listWorkUnits(f).map((k) => `${k.firstSeen}|${k.lastSeen}`);
    expect(seen()).toEqual(['2026-10-01T10:00:00.000Z|2026-10-01T10:00:00.000Z']);
    clock += 30_000; watchers.get(dir)!(); t.flush();
    expect(seen()).toEqual(['2026-10-01T10:00:00.000Z|2026-10-01T10:00:00.000Z']);
    clock += 31_000; watchers.get(dir)!(); t.flush();
    expect(seen()).toEqual(['2026-10-01T10:00:00.000Z|2026-10-01T10:01:01.000Z']);
  });

  it('a copied item gets one id: shown at its most advanced section, the copy noted', () => {
    const { f } = setup('## 📥 Inbox\n- Fix sidebar collapse on mobile\n\n## ✅ Done\n- ✅ Fix sidebar collapse on mobile → commit abc1234\n');
    t.flush();
    expect(bl()).toHaveLength(1);
    expect(bl()[0]).toMatchObject({ id: 'bl:u00000', kind: 'rocket', copies: [{ section: 'inbox', text: 'Fix sidebar collapse on mobile' }] });
    expect(readFileSync(f, 'utf8')).toBe('## 📥 Inbox\n- Fix sidebar collapse on mobile <!-- af:u00000 -->\n\n## ✅ Done\n- ✅ Fix sidebar collapse on mobile → commit abc1234 <!-- af:u00000 -->\n');
  });

  it('file changed between read and write ⇒ no write; the next recompute writes, ids kept via the DB', () => {
    const { dir, f } = setup('## 📥 Inbox\n- Alpha feature for sidebar\n');
    const edited = '## 📥 Inbox\n- Alpha feature for sidebar\n- Gamma new thing\n';
    onNewId = () => { onNewId = null; writeFileSync(f, edited); };
    t.flush();
    expect(readFileSync(f, 'utf8')).toBe(edited);
    expect(bl().map((u) => u.id)).toEqual(['bl:u00000']);
    watchers.get(dir)!();
    t.flush();
    expect(readFileSync(f, 'utf8')).toBe('## 📥 Inbox\n- Alpha feature for sidebar <!-- af:u00000 -->\n- Gamma new thing <!-- af:u00001 -->\n');
    expect(bl().map((u) => u.id)).toEqual(['bl:u00000', 'bl:u00001']);
  });

  it('a read-only backlog: the write fails quietly, the line still has the units, no retry until the file changes', () => {
    const { dir, f } = setup('## 📥 Inbox\n- Alpha feature for sidebar\n');
    chmodSync(f, 0o444);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    t.flush();
    expect(readFileSync(f, 'utf8')).toBe('## 📥 Inbox\n- Alpha feature for sidebar\n');
    expect(bl().map((u) => `${u.id}|${u.title}`)).toEqual(['bl:u00000|Alpha feature for sidebar']);
    watchers.get(dir)!();
    t.flush();
    expect(bl().map((u) => u.id)).toEqual(['bl:u00000']);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    chmodSync(f, 0o644);
  });

  it('the busy check reads another running session\'s events once per recompute, however many backlogs are pending', () => {
    repo.insertSession(session('s2', { state: 'running' }));
    repo.insertSession(session('s3', { state: 'idle' }));
    const { dir } = setup('## 📥 Inbox\n- Alpha feature for sidebar\n');
    const g = join(dir, 'other.md');
    writeFileSync(g, '## 📥 Inbox\n- Beta thing for the topbar\n');
    bus.publish(tool('Read', { file_path: g }));
    const spy = vi.spyOn(repo, 'eventsForSession');
    t.flush();
    expect(spy.mock.calls.filter(([id]) => id === 's2')).toHaveLength(1);
    expect(spy.mock.calls.filter(([id]) => id === 's3')).toHaveLength(0);   // not running: never read
    spy.mockRestore();
  });

  it('defers the marker write while a session that touched the backlog runs; writes once when it is idle', () => {
    repo.insertSession(session('s2', { state: 'running' }));
    const { dir, f } = setup('## 📥 Inbox\n- Alpha feature for sidebar\n');
    bus.publish(tool('Read', { file_path: f }, 's2'));
    t.flush();
    expect(readFileSync(f, 'utf8')).toBe('## 📥 Inbox\n- Alpha feature for sidebar\n');
    expect(bl().map((u) => u.id)).toEqual(['bl:u00000']);
    watchers.get(dir)!();
    t.flush();
    expect(readFileSync(f, 'utf8')).toBe('## 📥 Inbox\n- Alpha feature for sidebar\n');
    bus.publish({ t: 'session.updated', session: repo.updateSession('s2', { state: 'idle' }) });
    t.flush();
    const marked = '## 📥 Inbox\n- Alpha feature for sidebar <!-- af:u00000 -->\n';
    expect(readFileSync(f, 'utf8')).toBe(marked);
    utimesSync(f, 1_700_000_000, 1_700_000_000);
    const before = statSync(f).mtimeMs;
    watchers.get(dir)!();
    t.flush();
    expect(statSync(f).mtimeMs).toBe(before);
    expect(readFileSync(f, 'utf8')).toBe(marked);
    expect(t.get('s1')!.units.filter((u) => u.id.startsWith('bl:')).map((u) => u.id)).toEqual(['bl:u00000']);
  });

  it('an unwritable (symlinked) backlog keeps its ids across a restart through the DB', () => {
    const outside = tmpDir('af-out-');
    writeFileSync(join(outside, 'ui.md'), '## 📥 Inbox\n- Alpha feature for sidebar\n- Beta export button\n');
    mkdirSync(join(root, 'af'), { recursive: true });
    symlinkSync(outside, join(root, 'af', '.backlogs'));
    bus.publish(tool('Read', { file_path: join(root, 'af', '.backlogs', 'ui.md') }));
    t.flush();
    const ids = bl().map((u) => u.id);
    expect(ids).toEqual(['bl:u00000', 'bl:u00001']);
    t.stop();
    t = make(); t.start();
    expect(t.ensure('s1')!.units.filter((u) => u.id.startsWith('bl:')).map((u) => u.id)).toEqual(ids);
    expect(readFileSync(join(outside, 'ui.md'), 'utf8')).toBe('## 📥 Inbox\n- Alpha feature for sidebar\n- Beta export button\n');
    rmSync(outside, { recursive: true, force: true });
  });

  it('never writes a backlog whose folder resolves outside cwd (symlink)', () => {
    const outside = tmpDir('af-out-');
    writeFileSync(join(outside, 'ui.md'), '## 📥 Inbox\n- Idea\n');
    mkdirSync(join(root, 'af'), { recursive: true });
    symlinkSync(outside, join(root, 'af', '.backlogs'));
    bus.publish(tool('Read', { file_path: join(root, 'af', '.backlogs', 'ui.md') }));
    t.flush();
    expect(readFileSync(join(outside, 'ui.md'), 'utf8')).toBe('## 📥 Inbox\n- Idea\n');
    expect(bl().map((u) => u.title)).toEqual(['Idea']);
    rmSync(outside, { recursive: true, force: true });
  });
});

describe('LineTracker · confirm', () => {
  beforeEach(() => { repo.updateSession('s1', { state: 'idle' }); });
  it('a backlog rocket: the Done item moves to .backlogs/archive and the rocket is gone', () => {
    const dir = join(root, 'af', '.backlogs');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'ui.md');
    writeFileSync(f, '## 📥 Inbox\n- Next idea\n\n## ✅ Done\n- ✅ Shipped → commit abc1234\n  detail\n- ✅ Older\n');
    bus.publish(tool('Read', { file_path: f }));
    t.flush();
    const id = 'bl:u00000';   // Done items get ids first
    expect(t.get('s1')!.units.find((u) => u.id === id)).toMatchObject({ kind: 'rocket', station: 'delivered', title: 'Shipped' });
    const n = lines().length;
    t.confirm('s1', id);
    expect(readFileSync(f, 'utf8')).toBe('## 📥 Inbox\n- Next idea <!-- af:u00002 -->\n\n## ✅ Done\n- ✅ Older <!-- af:u00001 -->\n');
    expect(readFileSync(join(dir, 'archive', 'ui.md'), 'utf8')).toBe('# Archive: ui\n\n## ✅ Done\n- ✅ Shipped → commit abc1234 <!-- af:u00000 -->\n  detail\n');
    expect(t.get('s1')!.units.some((u) => u.id === id)).toBe(false);
    expect(t.get('s1')!.units.some((u) => u.id === 'bl:u00001')).toBe(true);
    expect(lines().length).toBe(n + 1);
    expect(repo.listConfirmed('s1')).toEqual([]);
  });

  it('a bl:<id> rocket: stale copies with the same marker leave the source too, archived under the Done line', () => {
    const dir = join(root, 'af', '.backlogs');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'ui.md');
    writeFileSync(f, '## 📥 Inbox\n- Fix sidebar collapse <!-- af:abc123 -->\n  old note\n- Other idea <!-- af:zzz999 -->\n\n## ✅ Done\n- ✅ Fix sidebar collapse → commit abc1234 <!-- af:abc123 -->\n');
    bus.publish(tool('Read', { file_path: f }));
    t.flush();
    expect(t.get('s1')!.units.find((u) => u.id === 'bl:abc123')).toMatchObject({ kind: 'rocket', copies: [{ section: 'inbox' }] });
    t.confirm('s1', 'bl:abc123');
    expect(readFileSync(f, 'utf8')).toBe('## 📥 Inbox\n- Other idea <!-- af:zzz999 -->\n\n## ✅ Done\n');
    expect(readFileSync(join(dir, 'archive', 'ui.md'), 'utf8'))
      .toBe('# Archive: ui\n\n## ✅ Done\n- ✅ Fix sidebar collapse → commit abc1234 <!-- af:abc123 -->\n  - (old copy) Fix sidebar collapse\n    old note\n');
    expect(t.get('s1')!.units.some((u) => u.id === 'bl:abc123')).toBe(false);
  });

  it('a built item shipped by a merge (not in Done): confirm records it, the backlog file is untouched; ticking it later brings it back', () => {
    const dir = join(root, '.backlogs');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'ui.md');
    const md = '## 📋 Ready\n- [ ] Export report as pdf → `feat/export-pdf`\n- [ ] Other thing\n';
    writeFileSync(f, md);
    bus.publish(tool('Read', { file_path: f }));
    bus.publish({ t: 'agent.spawned', sessionId: 's1', agentRef: 'sub:a', parentRef: 'main', kind: 'general-purpose', description: 'Export report pdf' });
    bus.publish({ ...tool('Write', { file_path: join(root, '.claude', 'worktrees', 'agent-a1', 'src', 'x.ts') }), agentRef: 'sub:a' } as AppEventBody);
    bus.publish({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:a' } as AppEventBody);
    bus.publish(tool('Bash', { command: 'git merge --no-ff feat/export-pdf' }));
    t.flush();
    const marked = readFileSync(f, 'utf8');
    const id = t.get('s1')!.units.find((u) => u.id.startsWith('bl:') && u.title.startsWith('Export'))!.id;
    expect(t.get('s1')!.units.find((u) => u.id === id)).toMatchObject({ kind: 'rocket', station: 'delivered', outcome: 'merged' });
    t.confirm('s1', id);
    expect(readFileSync(f, 'utf8')).toBe(marked);
    expect(existsSync(join(dir, 'archive'))).toBe(false);
    expect(repo.listConfirmed('s1')).toEqual([`${id}@shipped`]);
    expect(t.get('s1')!.units.some((u) => u.id === id)).toBe(false);
    expect(t.get('s1')!.units.some((u) => u.title === 'Other thing')).toBe(true);
    // Ticked Done later: the item is back as a Done rocket, and its Confirm archives it.
    writeFileSync(f, marked.replace('- [ ] Export', '- [x] Export'));
    watchers.get(dir)?.();
    t.flush();
    expect(t.get('s1')!.units.find((u) => u.id === id)).toMatchObject({ kind: 'rocket', outcome: 'done' });
  });

  it('another delivered rocket is recorded and stays dropped after a restart', () => {
    bus.publish(tool('Skill', { skill: 'superpowers:brainstorming', args: 'A' }));
    bus.publish(tool('Write', { file_path: join(root, 'src', 'x.ts') }));
    bus.publish(tool('Bash', { command: 'git merge --no-ff feat/a' }));
    t.flush();
    expect(t.get('s1')!.units.find((u) => u.id === 'rocket:idea:1')).toMatchObject({ station: 'delivered' });
    t.confirm('s1', 'rocket:idea:1');
    expect(t.get('s1')!.units.some((u) => u.id === 'rocket:idea:1')).toBe(false);
    expect(repo.listConfirmed('s1')).toEqual(['rocket:idea:1']);
    t.stop();
    const t2 = make(); t2.start();
    expect(t2.ensure('s1')!.units.some((u) => u.id === 'rocket:idea:1')).toBe(false);
    t2.stop();
  });

  it('anything but a delivered rocket of the line ⇒ 409, nothing recorded', () => {
    bus.publish(tool('Skill', { skill: 'superpowers:brainstorming', args: 'A' }));
    t.flush();
    for (const id of ['idea:1', 'rocket:nope', `bl:${join(root, '.backlogs', 'x.md')}#x`, 'bl:zzzzzz']) {
      expect(() => t.confirm('s1', id)).toThrow(expect.objectContaining({ status: 409 }));
    }
    expect(repo.listConfirmed('s1')).toEqual([]);
  });
});

describe('decorate hook (spec ci-status §3)', () => {
  it('every committed line passes through decorate', () => {
    const d = new LineTracker({ repo, bus, debounceMs: 0, watch: () => () => {}, decorate: (l) => ({ ...l, warning: 'decorated' }) });
    d.recompute('s1');
    expect(d.get('s1')!.warning).toBe('decorated');
    expect(lines().at(-1)!.line.warning).toBe('decorated');
  });
  it('a throwing decorate still commits the undecorated line', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const d = new LineTracker({ repo, bus, debounceMs: 0, watch: () => () => {}, decorate: () => { throw new Error('boom'); } });
    d.recompute('s1');
    expect(d.get('s1')).toBeTruthy();
    expect(lines().at(-1)!.line.sessionId).toBe('s1');
    err.mockRestore();
  });
});

describe('LineTracker awaiting (✋)', () => {
  it('reads the last main assistant message so the line knows the session waits for your approval', () => {
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'Đính kèm file trong comment', imageCount: 0 });
    bus.publish(tool('Skill', { skill: 'superpowers:brainstorming' }));
    bus.publish({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'Đây là thiết kế.' });
    bus.publish({ t: 'message.assistant', sessionId: 's1', agentRef: 'sub:x', text: 'Subagent nói gì đó?' });
    bus.publish({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'Bạn thấy thiết kế này ổn chưa?' });
    bus.publish({ t: 'turn.finished', sessionId: 's1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 1, isError: false });
    bus.publish({ t: 'session.updated', session: session('s1', { state: 'idle' }) });
    t.flush();
    expect(lines().at(-1)!.line.awaiting).toMatchObject({ station: 'brainstorm', unitId: 'idea:1', text: 'Bạn thấy thiết kế này ổn chưa?' });
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'ok', imageCount: 0 });
    t.flush();
    expect(lines().at(-1)!.line.awaiting ?? null).toBeNull();
  });

  it('Mark Done (session.reviewed) recomputes the line without the 👋', () => {
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'Đính kèm file trong comment', imageCount: 0 });
    bus.publish(tool('Skill', { skill: 'superpowers:brainstorming' }));
    bus.publish({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'Bạn thấy thiết kế này ổn chưa?' });
    bus.publish({ t: 'turn.finished', sessionId: 's1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 1, isError: false });
    bus.publish({ t: 'session.updated', session: session('s1', { state: 'idle' }) });
    t.flush();
    expect(lines().at(-1)!.line.awaiting).toBeTruthy();
    bus.publish({ t: 'session.reviewed', sessionId: 's1' });
    t.flush();
    expect(lines().at(-1)!.line.awaiting ?? null).toBeNull();
  });
});
