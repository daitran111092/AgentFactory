import { t } from '@af/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionLineDTO } from '@af/shared';
import { deriveStages, type Skin3D, type StageState } from '../three/stage-script.ts';
import { StageQueue, type Playing } from '../three/stage-queue.ts';
import { Focus } from '../three/focus.ts';
import { panelOf } from '../three/panel-state.ts';
import { panelCells } from '../three/layout.ts';
import { MAX_LANES, inProgress } from '../three/lanes.ts';
import { HEROES, heroOf, type HeroKey } from '../three/heroes.ts';

/** `state`: the present (parts count, 👋, running); `shown`: the state as of the scenes already played (the panel thumbnails,
 *  like the HTML frames — final review I1); `playing`: the scene on screen. */
export interface StageView { state: StageState; shown: StageState; playing: Playing; focused: boolean }
/** Idea choice is by the chips only (Ruling R13): the scene itself takes no clicks. */
export interface World3D { setStages(stages: StageView[]): void; setEngineer(e: { running: boolean; wait: boolean }): void;
  /** Something on screen moves (a scene playing, the agent running): ≤ 30 fps; else ≤ 5 fps. */
  setMoving(moving: boolean): void; dispose(): void }
type CreateWorld = (host: HTMLElement, opts: { still: boolean; engineer: Skin3D['engineer']; cloudOnly: boolean; hero?: HeroKey; onError?(reason: string): void }) => Promise<World3D>;

const still = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const STATION_LABELS = () => ({ queued: t('workflow.station.queued'), implement: 'Implement', review: 'Review', fix: 'Fix', done: t('workflow.station.done') }) as const;
const fmtLag = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`);

/** Compact chip label: "Task 2/3", "Ready to launch", "Brainstorm". */
const CHIP_STEP = (): Partial<Record<StageState['phase'], string>> => ({ hologram: 'Spec', planning: 'Plan', assembled: t('workflow.assemble'), final: 'Final', finish: 'Finish', ready: 'Ready' });
const chipStep = (s: StageState) => CHIP_STEP()[s.phase] ?? statusOf(s, HEROES[0].key).split(' · ')[0];

/** The status line; finish follows the hero (its profile finishLabel — spec §3). */
export function statusOf(st: StageState, hero: HeroKey): string {
  switch (st.phase) {
    case 'brainstorm': return 'Brainstorm';
    case 'hologram': return t('workflow.specDone');
    case 'planning': return t('workflow.planning');
    case 'build': {
      const going = inProgress(st);
      if (going.length >= 2) {
        const shown = going.slice(0, MAX_LANES), more = going.length > MAX_LANES ? ` +${going.length - MAX_LANES}` : '';
        if (shown.every((t) => t.station === shown[0].station)) return `Task ${shown.map((t) => t.i).join(', ')}${more}/${st.n} · ${STATION_LABELS()[shown[0].station]}`;
        return `Task ${shown.map((t) => `${t.i} ${STATION_LABELS()[t.station]}`).join(' · ')}${more}`;
      }
      const cur = st.tasks.find((t) => t.active) ?? st.tasks.find((t) => t.station !== 'done' && t.station !== 'queued');
      return cur ? `Task ${cur.i}/${st.n} · ${STATION_LABELS()[cur.station]}` : t('workflow.tasksDone', { done: st.tasks.filter((x) => x.station === 'done').length, n: st.n });
    }
    case 'assembled': return t('workflow.assemble');
    case 'final': return st.finalFix ? 'Final review · fix' : 'Final review';
    case 'finish': return heroOf(hero).finishLabel;
    case 'ready': return 'Ready to launch';
  }
}

/** 3D skin of the Workflow (spec §4): the scene + an HTML overlay (panel frames, idea chips, status, lag, 👋 ❓, +N). */
export default function Workflow3D({ line, onOpenChat, onFallback, onFocus, selectedRoot = null, createWorld, speed = 1, hero = HEROES[0].key }: {
  line: SessionLineDTO; onOpenChat(): void; onFallback(reason: string): void; selectedRoot?: string | null; createWorld?: CreateWorld;
  /** How fast the scene queue plays (the demo's ×2 / ×4); the world's own animations keep real time. */
  speed?: number;
  /** 🚀 / 🤖 (spec decision 1): read once at creation — a change remounts the view (`key`). */
  hero?: HeroKey;
  /** The root the scene plays (auto-follow or pinned), for the step chain in the header. */
  onFocus?(rootId: string | null): void;
}) {
  const skin = useMemo(() => deriveStages(line), [line]);
  const host = useRef<HTMLDivElement>(null);
  const world = useRef<World3D | null>(null);
  const queues = useRef(new Map<string, { q: StageQueue; startedAt: number; key: string }>());
  const focus = useRef(new Focus());
  const clock = useRef(0);
  const speedRef = useRef(speed); speedRef.current = speed;
  const [, setFrame] = useState(0);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [focused, setFocused] = useState<string | null>(null);
  // A frame that throws (world or queue) stops the 3D view and falls back to 2D with a note, instead of freezing.
  const failed = useRef(false);
  const fbRef = useRef(onFallback); fbRef.current = onFallback;
  const fail = (reason: string) => { if (!failed.current) { failed.current = true; fbRef.current(reason); } };

  // Queues follow the line: new stage = open on its present; known stage = push (diff → scenes); gone = dropped.
  const seen = useRef<Skin3D | null>(null);
  if (seen.current !== skin) {
    const ids = new Set(skin.stages.map((s) => s.rootId));
    for (const id of [...queues.current.keys()]) if (!ids.has(id)) queues.current.delete(id);
    for (const s of skin.stages) {
      const e = queues.current.get(s.rootId);
      if (e) e.q.push(s); else queues.current.set(s.rootId, { q: new StageQueue(s, { still: still() }), startedAt: clock.current, key: '' });
    }
    seen.current = skin;
  }
  useEffect(() => { if (selectedRoot) focus.current.pin(selectedRoot); }, [selectedRoot]);

  // The engineer follows the line (running / 👋), not just the state the world was created with.
  const engRef = useRef(skin.engineer); engRef.current = skin.engineer;
  useEffect(() => { world.current?.setEngineer({ running: skin.engineer.running, wait: skin.engineer.wait }); }, [skin.engineer.running, skin.engineer.wait]);

  const create: CreateWorld = createWorld ?? (async (h, o) => (await import('../three/world.ts')).createWorld(h, o));
  useEffect(() => {
    let alive = true;
    create(host.current!, { still: still(), engineer: skin.engineer, cloudOnly: skin.kind === 'cloud', hero, onError: (r) => { if (alive) fail(r); } })
      .then((w) => { if (alive) { world.current = w; w.setEngineer(engRef.current); } else w.dispose(); })
      .catch((e: unknown) => { if (alive) fail(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; world.current?.dispose(); world.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The host's CSS size: the world draws the thumbnails into panelCells of exactly this, so the frames must use it too.
  useEffect(() => {
    const el = host.current; if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // One clock for queues, focus and the world; stops while the tab is hidden. The overlay re-renders only when what it shows
  // changed (focused root, a playing scene, the lag readout).
  useEffect(() => {
    let raf = 0, last = performance.now(), sig = '', dead = false;
    const step = (now: number) => {
      raf = 0;
      if (document.hidden) return;                                   // resumed by visibilitychange
      try { frame(now); } catch (e) { dead = true; fail(e instanceof Error ? e.message : String(e)); return; }
      raf = requestAnimationFrame(step);
    };
    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000); last = now; clock.current += dt;
      const views: StageView[] = [];
      const starts: { rootId: string; startedAt: number; running: boolean }[] = [];
      let moving = false, s = '';
      for (const [id, e] of queues.current) {
        e.q.tick(dt * speedRef.current);
        const p = e.q.playing(); const key = JSON.stringify(p.scene);
        if (key !== e.key) { e.key = key; e.startedAt = clock.current; }
        const lag = e.q.lag();
        starts.push({ rootId: id, startedAt: e.startedAt, running: !p.resting || e.q.state.running });
        views.push({ state: e.q.state, shown: e.q.shown, playing: p, focused: false });
        if (!p.resting || e.q.state.running) moving = true;
        s += `${id}|${key}|${p.k}|${lag > 5 ? Math.round(lag) : 0};`;
      }
      const f = focus.current.update(clock.current, starts);
      for (const v of views) v.focused = v.state.rootId === f;
      world.current?.setStages(views); world.current?.setMoving(moving);
      s = `${f}|${focus.current.pinned}#${s}`;
      if (s !== sig) { sig = s; setFocused(f); setFrame((x) => x + 1); }
    };
    const wake = () => { if (!raf && !dead && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(step); } };
    document.addEventListener('visibilitychange', wake);
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', wake); };
  }, []);

  const shownRoot = focused ?? skin.stages.at(-1)?.rootId ?? null;
  const focusRef = useRef(onFocus); focusRef.current = onFocus;
  useEffect(() => { focusRef.current?.(shownRoot); }, [shownRoot]);
  const cur = queues.current.get(shownRoot ?? '');
  const st = cur?.q.shown ?? skin.stages.at(-1);                   // what has played, not the present (final review #5)
  const waiter = skin.stages.find((s) => s.wait);                   // 👋 is immediate, whichever stage waits
  const lag = cur?.q.lag() ?? 0;
  const playing = cur?.q.playing();
  const cells = st && playing ? panelOf(playing.scene, playing.k, st) : null;
  const rects = cells ? panelCells(cells.length, size.w || 1200, size.h || 700) : [];
  return (
    <div className="w3d" data-testid="w3d">
      <div ref={host} className="w3d-host" data-testid="w3d-host" />
      {cells && cells.map((c, idx) => c.present && (
        <div key={c.i} className={`w3d-cell ${c.active ? 'current' : c.look === 'final' ? 'done' : 'todo'}`} data-testid="w3d-cell"
          data-state={c.active ? 'current' : c.look === 'final' ? 'done' : 'todo'} title={`Task ${c.i} · ${st?.tasks.find((t) => t.i === c.i)?.title ?? ''}`}
          style={{ left: rects[idx].x, top: rects[idx].y, width: rects[idx].w, height: rects[idx].h }}><span>{c.i}</span></div>
      ))}
      <div className="w3d-topleft">
        {skin.stages.length >= 2 && (
          <div className="w3d-chips" role="group" aria-label={t('workflow.ideasAria')}>
            <button type="button" data-testid="w3d-chip-auto" aria-pressed={!focus.current.pinned} onClick={() => { focus.current.pin(null); setFrame((x) => x + 1); }}>{t('workflow.auto')}</button>
            {skin.stages.map((s) => (
              <button key={s.rootId} type="button" data-testid="w3d-chip" aria-pressed={s.rootId === shownRoot && !!focus.current.pinned} title={s.title}
                onClick={() => { focus.current.pin(s.rootId); setFrame((x) => x + 1); }}>{s.title.slice(0, 18)} · {chipStep(s)}</button>
            ))}
          </div>
        )}
      {lag > 5 && (
          <div className="w3d-lag" data-testid="w3d-lag">
            {t('workflow.lag', { lag: fmtLag(lag) })} <button type="button" onClick={() => { cur?.q.catchUp(); setFrame((x) => x + 1); }}>{t('workflow.catchUp')}</button>
          </div>
        )}
      </div>
      {st && <div className="w3d-status" data-testid="w3d-status">{st.title} · {statusOf(st, hero)}</div>}
      {skin.hidden > 0 && <span className="w3d-hidden" data-testid="w3d-hidden">+{skin.hidden}</span>}
      {waiter && <button type="button" className="w3d-bubble wait" data-testid="w3d-wait" title={waiter.wait ?? ''} onClick={onOpenChat}>👋</button>}
      {skin.stages.some((s) => s.ask) && <button type="button" className="w3d-bubble ask" data-testid="w3d-ask" onClick={onOpenChat}>?</button>}
    </div>
  );
}
