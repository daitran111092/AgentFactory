import { t } from '@af/shared';
import { useSyncExternalStore } from 'react';

export type Dir = 'row' | 'col';
/** root: empty-pane project preset. */
export interface Pane { id: string; session: string | null; root?: string }
export interface Ratios { outer: number; inner1: number; inner2: number }
/** panes length 1..4; focus = index into panes. */
export interface Desk { id: string; name: string | null; dir: Dir; panes: Pane[]; ratios: Ratios; focus: number }
export interface DesksState { desks: Desk[]; activeId: string }

export const DESKS_KEY = 'af.desks.v1';
export const MAX_PANES = 4;

let counter = 0;
function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* fall through */ }
  return `id-${Date.now().toString(36)}-${++counter}`;
}

const HALF: Ratios = { outer: 0.5, inner1: 0.5, inner2: 0.5 };
const emptyPane = (root?: string): Pane => (root ? { id: newId(), session: null, root } : { id: newId(), session: null });
const makeDesk = (): Desk => ({ id: newId(), name: null, dir: 'row', panes: [emptyPane()], ratios: { ...HALF }, focus: 0 });

export function defaultDesks(): DesksState {
  const d = makeDesk();
  return { desks: [d], activeId: d.id };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ratio = (v: unknown): number => (typeof v === 'number' && v > 0 && v < 1 ? v : 0.5);

function parseDesk(raw: unknown): Desk | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !Array.isArray(raw.panes)) return null;
  const seen = new Set<string>();
  const panes: Pane[] = [];
  for (const p of raw.panes.slice(0, MAX_PANES)) {
    if (!isObj(p) || typeof p.id !== 'string') continue;
    let session = typeof p.session === 'string' ? p.session : null;
    if (session !== null) { if (seen.has(session)) session = null; else seen.add(session); }
    const pane: Pane = { id: p.id, session };
    if (session === null && typeof p.root === 'string') pane.root = p.root;
    panes.push(pane);
  }
  if (panes.length === 0) return null;
  const r = isObj(raw.ratios) ? raw.ratios : {};
  const focus = typeof raw.focus === 'number' && Number.isInteger(raw.focus) && raw.focus >= 0 && raw.focus < panes.length ? raw.focus : 0;
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : null,
    dir: raw.dir === 'col' ? 'col' : 'row',
    panes,
    ratios: { outer: ratio(r.outer), inner1: ratio(r.inner1), inner2: ratio(r.inner2) },
    focus,
  };
}

export function parseDesks(raw: unknown): DesksState {
  if (!isObj(raw) || !Array.isArray(raw.desks)) return defaultDesks();
  const ids = new Set<string>();
  const list: Desk[] = [];
  for (const x of raw.desks) {
    const d = parseDesk(x);
    if (d && !ids.has(d.id)) { ids.add(d.id); list.push(d); }
  }
  if (list.length === 0) return defaultDesks();
  const activeId = typeof raw.activeId === 'string' && ids.has(raw.activeId) ? raw.activeId : list[0].id;
  return { desks: list, activeId };
}

export function activeDesk(s: DesksState): Desk {
  return s.desks.find((d) => d.id === s.activeId) ?? s.desks[0];
}

export function focusedSession(s: DesksState): string | null {
  const d = activeDesk(s);
  return d.panes[d.focus]?.session ?? null;
}

export function deskSessionIds(d: Desk): string[] {
  return d.panes.flatMap((p) => (p.session ? [p.session] : []));
}

/** Replace the active Desk via fn; same reference from fn ⇒ same state. */
function withActive(s: DesksState, fn: (d: Desk) => Desk): DesksState {
  const cur = activeDesk(s);
  const next = fn(cur);
  if (next === cur) return s;
  return { ...s, desks: s.desks.map((d) => (d === cur ? next : d)) };
}

const setFocus = (d: Desk, focus: number): Desk => (d.focus === focus ? d : { ...d, focus });

export function openInFocused(s: DesksState, sessionId: string): DesksState {
  return withActive(s, (d) => {
    const at = d.panes.findIndex((p) => p.session === sessionId);
    if (at >= 0) return setFocus(d, at);
    return { ...d, panes: d.panes.map((p, i) => (i === d.focus ? { id: p.id, session: sessionId } : p)) };
  });
}

export function openBeside(s: DesksState, sessionId: string): DesksState {
  return withActive(s, (d) => {
    const at = d.panes.findIndex((p) => p.session === sessionId);
    if (at >= 0) return setFocus(d, at);
    if (d.panes.length >= MAX_PANES) {
      return { ...d, panes: d.panes.map((p, i) => (i === d.focus ? { id: p.id, session: sessionId } : p)) };
    }
    const panes = [...d.panes, { id: newId(), session: sessionId }];
    return { ...d, dir: d.panes.length === 1 ? 'row' : d.dir, panes, focus: panes.length - 1 };
  });
}

export function addPane(s: DesksState, dir?: Dir): DesksState {
  return withActive(s, (d) => {
    if (d.panes.length >= MAX_PANES) return d;
    const panes = [...d.panes, emptyPane()];
    return { ...d, dir: d.panes.length === 1 && dir ? dir : d.dir, panes, focus: panes.length - 1 };
  });
}

export function closePane(s: DesksState, index: number): DesksState {
  return withActive(s, (d) => {
    if (d.panes.length <= 1 || index < 0 || index >= d.panes.length) return d;
    const panes = d.panes.filter((_, i) => i !== index);
    const focus = index < d.focus ? d.focus - 1 : Math.min(d.focus, panes.length - 1);
    return { ...d, panes, focus, dir: panes.length === 1 ? 'row' : d.dir, ratios: { ...HALF } };
  });
}

export function focusPane(s: DesksState, index: number): DesksState {
  return withActive(s, (d) => (index < 0 || index >= d.panes.length ? d : setFocus(d, index)));
}

export function setEmpty(s: DesksState, root?: string): DesksState {
  return withActive(s, (d) => ({
    ...d,
    panes: d.panes.map((p, i) => (i === d.focus ? (root ? { id: p.id, session: null, root } : { id: p.id, session: null }) : p)),
  }));
}

export function fillPane(s: DesksState, paneId: string, sessionId: string): DesksState {
  return withActive(s, (d) => {
    const i = d.panes.findIndex((p) => p.id === paneId);
    if (i < 0 || d.panes[i].session === sessionId) return d;
    if (d.panes.some((p) => p.session === sessionId)) return d;
    return { ...d, panes: d.panes.map((p, j) => (j === i ? { id: p.id, session: sessionId } : p)) };
  });
}

export function setRatio(s: DesksState, key: keyof Ratios, value: number): DesksState {
  if (!(value > 0 && value < 1)) return s;
  return withActive(s, (d) => (d.ratios[key] === value ? d : { ...d, ratios: { ...d.ratios, [key]: value } }));
}

export function newDesk(s: DesksState): DesksState {
  const d = makeDesk();
  return { desks: [...s.desks, d], activeId: d.id };
}

export function deleteDesk(s: DesksState, id: string): DesksState {
  const i = s.desks.findIndex((d) => d.id === id);
  if (i < 0 || s.desks.length <= 1) return s;
  const list = s.desks.filter((d) => d.id !== id);
  const activeId = s.activeId !== id ? s.activeId : (list[i] ?? list[i - 1]).id;
  return { desks: list, activeId };
}

export function renameDesk(s: DesksState, id: string, name: string | null): DesksState {
  const next = name?.trim() ? name.trim() : null;
  const cur = s.desks.find((d) => d.id === id);
  if (!cur || cur.name === next) return s;
  return { ...s, desks: s.desks.map((d) => (d === cur ? { ...d, name: next } : d)) };
}

export function switchDesk(s: DesksState, id: string): DesksState {
  if (s.activeId === id || !s.desks.some((d) => d.id === id)) return s;
  return { ...s, activeId: id };
}

export function forgetSession(s: DesksState, sessionId: string): DesksState {
  let changed = false;
  const list = s.desks.map((d) => {
    if (!d.panes.some((p) => p.session === sessionId)) return d;
    changed = true;
    return { ...d, panes: d.panes.map((p) => (p.session === sessionId ? { id: p.id, session: null } : p)) };
  });
  return changed ? { ...s, desks: list } : s;
}

export function deskTitle(d: Desk, titleOf: (sessionId: string) => string | undefined): string {
  if (d.name) return d.name;
  const first = d.panes[0]?.session;
  return (first ? titleOf(first) : undefined) || t('desk.new');
}

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

function loadDesks(): DesksState {
  try {
    const raw = storage()?.getItem(DESKS_KEY);
    return raw ? parseDesks(JSON.parse(raw)) : defaultDesks();
  } catch {
    return defaultDesks();
  }
}

function saveDesks(s: DesksState): void {
  try { storage()?.setItem(DESKS_KEY, JSON.stringify(s)); } catch { /* blocked or full: keep in memory */ }
}

let current: DesksState = loadDesks();
const subs = new Set<() => void>();

export const desks = {
  get: (): DesksState => current,
  set(fn: (s: DesksState) => DesksState): void {
    const next = fn(current);
    if (next === current) return;
    current = next;
    saveDesks(current);
    subs.forEach((f) => f());
  },
  /** Replace without persisting (boot, tests). */
  replace(s: DesksState): void { current = s; subs.forEach((f) => f()); },
  subscribe(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; },
};

/** Selector must return a reference stored in the desks state. */
export function useDesks<T>(sel: (s: DesksState) => T): T {
  return useSyncExternalStore(desks.subscribe, () => sel(desks.get()));
}
