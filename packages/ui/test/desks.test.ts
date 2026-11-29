// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DESKS_KEY, MAX_PANES, activeDesk, addPane, closePane, deleteDesk, deskSessionIds, deskTitle, defaultDesks, desks,
  focusPane, focusedSession, fillPane, forgetSession, newDesk, openBeside, openInFocused, parseDesks, renameDesk,
  setEmpty, setRatio, switchDesk, type DesksState, type Pane,
} from '../src/state/desks';

let n = 0;
const pane = (session: string | null, root?: string): Pane => ({ id: `p${++n}`, session, ...(root ? { root } : {}) });
const mk = (sessions: (string | null)[], over: Partial<DesksState['desks'][0]> = {}): DesksState => ({
  desks: [{ id: 'd1', name: null, dir: 'row', panes: sessions.map((s) => pane(s)), ratios: { outer: 0.5, inner1: 0.5, inner2: 0.5 }, focus: 0, ...over }],
  activeId: 'd1',
});
const sess = (s: DesksState) => activeDesk(s).panes.map((p) => p.session);

describe('defaultDesks / parseDesks', () => {
  it('default shape', () => {
    const s = defaultDesks();
    expect(s.desks).toHaveLength(1);
    const d = s.desks[0];
    expect(d.panes).toHaveLength(1);
    expect(d.panes[0].session).toBeNull();
    expect(d).toEqual(expect.objectContaining({ dir: 'row', focus: 0, name: null, ratios: { outer: 0.5, inner1: 0.5, inner2: 0.5 } }));
    expect(s.activeId).toBe(d.id);
  });
  it('invalid input → default', () => {
    for (const raw of [null, undefined, 'x', { desks: 'x' }, { desks: [], activeId: 'a' }]) {
      const s = parseDesks(raw);
      expect(s.desks).toHaveLength(1);
      expect(s.desks[0].panes).toHaveLength(1);
      expect(s.desks[0].panes[0].session).toBeNull();
    }
  });
  it('truncates, clamps, repairs', () => {
    const d = (over: object) => ({ id: 'd', name: 'N', dir: 'col', panes: [1, 2, 3, 4, 5].map((i) => ({ id: `x${i}`, session: `s${i}` })), ratios: { outer: 0.3, inner1: 0.5, inner2: 0.5 }, focus: 0, ...over });
    expect(parseDesks({ desks: [d({})], activeId: 'd' }).desks[0].panes).toHaveLength(4);
    expect(parseDesks({ desks: [d({ focus: 9 })], activeId: 'd' }).desks[0].focus).toBe(0);
    expect(parseDesks({ desks: [d({ focus: -1 })], activeId: 'd' }).desks[0].focus).toBe(0);
    expect(parseDesks({ desks: [d({})], activeId: 'zzz' }).activeId).toBe('d');
    const r = parseDesks({ desks: [d({ ratios: { outer: 0, inner1: 1.5, inner2: 'a' } })], activeId: 'd' }).desks[0].ratios;
    expect(r).toEqual({ outer: 0.5, inner1: 0.5, inner2: 0.5 });
    const dup = parseDesks({ desks: [d({ panes: [{ id: 'a', session: 's' }, { id: 'b', session: 's' }] })], activeId: 'd' });
    expect(sess(dup)).toEqual(['s', null]);
  });
  it('roundtrips', () => {
    const s = mk(['a', null, 'b']);
    expect(parseDesks(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });
});

describe('transitions', () => {
  it('openInFocused replaces focused', () => {
    expect(sess(openInFocused(mk(['a', 'b']), 'c'))).toEqual(['c', 'b']);
  });
  it('openInFocused already open elsewhere → focus only', () => {
    const s = openInFocused(mk(['a', 'b']), 'b');
    expect(sess(s)).toEqual(['a', 'b']);
    expect(activeDesk(s).focus).toBe(1);
  });
  it('openInFocused same as focused → same ref', () => {
    const s = mk(['a', 'b']);
    expect(openInFocused(s, 'a')).toBe(s);
  });
  it('openBeside n=1→2 row, focused', () => {
    const s = openBeside(mk(['a']), 'b');
    expect(sess(s)).toEqual(['a', 'b']);
    expect(activeDesk(s)).toEqual(expect.objectContaining({ dir: 'row', focus: 1 }));
  });
  it('openBeside n=2→3 keeps dir', () => {
    const s = openBeside(mk(['a', 'b'], { dir: 'col' }), 'c');
    expect(sess(s)).toEqual(['a', 'b', 'c']);
    expect(activeDesk(s).dir).toBe('col');
  });
  it('openBeside n=4 replaces focused', () => {
    const s = openBeside(mk(['a', 'b', 'c', 'd'], { focus: 2 }), 'e');
    expect(sess(s)).toEqual(['a', 'b', 'e', 'd']);
  });
  it('openBeside already open → focus only', () => {
    const s = openBeside(mk(['a', 'b']), 'b');
    expect(sess(s)).toEqual(['a', 'b']);
    expect(activeDesk(s).focus).toBe(1);
  });
  it('addPane', () => {
    const s = addPane(mk(['a']), 'col');
    expect(activeDesk(s)).toEqual(expect.objectContaining({ dir: 'col', focus: 1 }));
    expect(sess(s)).toEqual(['a', null]);
    const full = mk(['a', 'b', 'c', 'd']);
    expect(addPane(full)).toBe(full);
    expect(MAX_PANES).toBe(4);
  });
  it('addPane at n=2 ignores dir', () => {
    expect(activeDesk(addPane(mk(['a', 'b'], { dir: 'row' }), 'col')).dir).toBe('row');
  });
  it('closePane', () => {
    const s0 = mk(['A', 'B', 'C', 'D'], { ratios: { outer: 0.3, inner1: 0.4, inner2: 0.6 } });
    const s = closePane(s0, 1);
    expect(sess(s)).toEqual(['A', 'C', 'D']);
    expect(activeDesk(s).ratios).toEqual({ outer: 0.5, inner1: 0.5, inner2: 0.5 });
    const last = closePane(mk(['A', 'B'], { focus: 1 }), 1);
    expect(activeDesk(last).focus).toBe(0);
    const one = mk(['A']);
    expect(closePane(one, 0)).toBe(one);
    expect(activeDesk(closePane(mk(['A', 'B'], { dir: 'col' }), 0)).dir).toBe('row');
  });
  it('closePane keeps focus on the same pane when closing earlier one', () => {
    const s = closePane(mk(['A', 'B', 'C'], { focus: 2 }), 0);
    expect(focusedSession(s)).toBe('C');
  });
  it('focusPane / setEmpty / fillPane / setRatio', () => {
    const s = mk(['a', 'b']);
    expect(focusedSession(focusPane(s, 1))).toBe('b');
    expect(focusPane(s, 5)).toBe(s);
    const e = setEmpty(focusPane(s, 1), '/root');
    expect(activeDesk(e).panes[1]).toEqual(expect.objectContaining({ session: null, root: '/root' }));
    const id = activeDesk(e).panes[1].id;
    const f = fillPane(e, id, 'z');
    expect(activeDesk(f).panes[1].session).toBe('z');
    expect(activeDesk(f).panes[1].root).toBeUndefined();
    const r = setRatio(s, 'outer', 0.7);
    expect(activeDesk(r).ratios.outer).toBe(0.7);
    expect(setRatio(s, 'outer', 0.5)).toBe(s);
    expect(setRatio(s, 'outer', 1.2)).toBe(s);
  });
  it('fillPane already open elsewhere → no duplicate', () => {
    const s = mk(['a', null]);
    const f = fillPane(s, activeDesk(s).panes[1].id, 'a');
    expect(sess(f)).toEqual(['a', null]);
  });
  it('forgetSession in all desks', () => {
    let s = mk(['s1', 's2']);
    s = newDesk(s);
    s = { ...s, desks: s.desks.map((d, i) => (i === 1 ? { ...d, panes: [{ ...d.panes[0], session: 's1' }] } : d)) };
    const f = forgetSession(s, 's1');
    expect(f.desks.flatMap(deskSessionIds)).toEqual(['s2']);
    expect(forgetSession(f, 's1')).toBe(f);
  });
});

describe('desk management', () => {
  it('newDesk / switch / delete / rename', () => {
    let s = newDesk(mk(['a']));
    expect(s.desks).toHaveLength(2);
    expect(s.activeId).toBe(s.desks[1].id);
    s = switchDesk(s, 'd1');
    expect(s.activeId).toBe('d1');
    expect(switchDesk(s, 'nope')).toBe(s);
    const d2 = s.desks[1].id;
    s = deleteDesk(s, 'd1');
    expect(s.desks).toHaveLength(1);
    expect(s.activeId).toBe(d2);
    expect(deleteDesk(s, d2)).toBe(s);
  });
  it('delete active picks next, else previous', () => {
    let s = newDesk(newDesk(mk([null])));
    const [a, b, c] = s.desks.map((d) => d.id);
    s = switchDesk(s, b);
    expect(deleteDesk(s, b).activeId).toBe(c);
    s = switchDesk(s, c);
    expect(deleteDesk(s, c).activeId).toBe(b);
    s = switchDesk(s, a);
    expect(deleteDesk(s, b).activeId).toBe(a);
  });
  it('rename / title', () => {
    const s = mk(['a']);
    expect(activeDesk(renameDesk(s, 'd1', '  ')).name).toBeNull();
    expect(activeDesk(renameDesk(s, 'd1', ' Hi ')).name).toBe('Hi');
    const d = activeDesk(s);
    expect(deskTitle(d, (id) => (id === 'a' ? 'Alpha' : undefined))).toBe('Alpha');
    expect(deskTitle(d, () => undefined)).toBe('New desk');
    expect(deskTitle(d, () => '')).toBe('New desk');
    expect(deskTitle({ ...d, name: 'N' }, () => 'Alpha')).toBe('N');
  });
});

describe('persistence', () => {
  beforeEach(() => localStorage.clear());
  it('set writes JSON under key', () => {
    const next = newDesk(desks.get());
    desks.set(() => next);
    expect(localStorage.getItem(DESKS_KEY)).toBe(JSON.stringify(next));
    expect(desks.get()).toBe(next);
  });
  it('set with same ref does not notify', () => {
    let calls = 0;
    const off = desks.subscribe(() => calls++);
    desks.set((s) => s);
    expect(calls).toBe(0);
    desks.set(newDesk);
    expect(calls).toBe(1);
    off();
  });
  it('replace does not persist', () => {
    localStorage.clear();
    desks.replace(defaultDesks());
    expect(localStorage.getItem(DESKS_KEY)).toBeNull();
  });
});
