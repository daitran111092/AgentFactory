import { t } from '@af/shared';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useStore, store } from '../state/store.ts';
import { Api } from '../api.ts';
import { beltRoute, buildLineScene, lineCounts, lineExit } from '../line/line-scene.ts';
import { deliveredRoots, saveCleared, withoutCleared } from '../line/line-clear.ts';
import { drawScene } from '../line/draw.ts';
import { fitBoundsIn, panBy, zoomAt, type Camera, type Viewport } from '../line/camera.ts';
import { hitRegions, hitTest, type HitRegion } from '../line/hit.ts';
import type { Scene } from '../line/types.ts';
import { diffTweens, tweened, type Tween } from '../line/tween.ts';
import { CHAT_FRAC, chatWidthCss } from './wf-layout.ts';
import { LineUnitPanel } from './LineUnitPanel.tsx';
import { WorkTreePanel } from './WorkTreePanel.tsx';
import { Wave } from './Wave.tsx';
import { StepChain } from './StepChain.tsx';
import { reloadForStaleChunk } from '../stale-chunk.ts';
import { loadSkin, saveSkin, type Skin } from '../three/skin.ts';
import { loadHero, saveHero, type Hero } from '../three/hero.ts';
import { HEROES } from '../three/heroes.ts';

/**
 * A chunk that fails to load reports through onFallback instead of blanking the view (spec §7) — after one reload,
 * since a tab opened before a release asks for chunk names the new build no longer has (stale-chunk.ts).
 */
const Workflow3D = lazy(() => import('./Workflow3D.tsx').catch((e: unknown) => (reloadForStaleChunk(e) ? new Promise<never>(() => {}) : {
  default: function ChunkFailed({ onFallback }: { onFallback(reason: string): void }) {
    useEffect(() => { onFallback(e instanceof Error ? e.message : String(e)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return <></>;
  },
})));

const NO_IDS: string[] = [];
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** `drawn`: what the last frame showed (tweened), to start the next station-change rides from; `tweens`: rides in flight. */
interface Loop { cam: Camera; vp: Viewport; dpr: number; raf: number | null; regions: HitRegion[]; scene: Scene | null; selectedId: string | null;
  drag: { x: number; y: number; cam: Camera; moved: boolean } | null; userMoved: boolean; kick: () => void;
  drawn: Scene | null; tweensFor: Scene | null; tweens: Tween[] }

/** The Session Line of one session as a shapez line (spec session-line §6). Read-only. */
export function WorkflowView({ sessionId, onBack, onOpenChat, chat }: { sessionId: string; onBack(): void; onOpenChat(id: string): void; chat?: ReactNode }) {
  const rawLine = useStore((s) => s.lines[sessionId]);
  // Delivered roots you cleared from the Worktree: hidden in the UI only (tree, canvas, sidebar chip), kept per session across reloads.
  const clearedIds = useStore((s) => s.lineCleared[sessionId]) ?? NO_IDS;
  const line = useMemo(() => (rawLine ? withoutCleared(rawLine, clearedIds) : rawLine), [rawLine, clearedIds]);
  const delivered = useMemo(() => (line ? deliveredRoots(line) : []), [line]);
  const session = useStore((s) => s.sessions[sessionId]);
  const [now, setNow] = useState(() => Date.now());
  const [selected, setSelected] = useState<string | null>(null);
  // Collapsed by default (spec #4); not remembered.
  const [treeOpen, setTreeOpen] = useState(false);
  const [skin, setSkin] = useState<Skin>(() => loadSkin());
  const [fallback, setFallback] = useState<string | null>(null);
  const [focused3d, setFocused3d] = useState<string | null>(null);
  const pickSkin = (s: Skin) => { saveSkin(s); setSkin(s); setFallback(null); };
  // 🚀 / 🤖 (spec decision 1): one choice for every session; the `key` remounts the world (old dispose runs first).
  const [hero, setHero] = useState<Hero>(() => loadHero());
  const pickHero = (h: Hero) => { saveHero(h); setHero(h); setFallback(null); };
  const show3d = skin === '3d' && !fallback;
  const selectedRoot = selected && line ? line.units.find((u) => u.id === selected)?.rootId ?? null : null;
  const scene = useMemo(() => (line ? buildLineScene(line, now) : null), [line, now]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loop = useRef<Loop>({ cam: { x: 0, y: 0, z: 1 }, vp: { w: 1, h: 1 }, dpr: 1, raf: null, regions: [], scene, selectedId: null, drag: null, userMoved: false, kick: () => {},
    drawn: null, tweensFor: null, tweens: [] });
  loop.current.scene = scene;
  loop.current.selectedId = selected ? (selected.startsWith('worker:') ? `agent:worker-${selected.slice(7)}` : `unit:${selected}`) : null;

  // A session outside the boot window has no line in the store yet: fetch it once.
  const fetched = useRef<string | null>(null);
  useEffect(() => {
    if (rawLine || fetched.current === sessionId) return;
    fetched.current = sessionId;
    Api.sessionLine(sessionId).then((l) => store.set((s) => ({ ...s, lines: { ...s.lines, [sessionId]: l } }))).catch(() => {});
  }, [rawLine, sessionId]);

  // Elapsed labels tick once a second while something runs.
  useEffect(() => {
    if (!scene?.animated) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [scene?.animated]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const s = loop.current;
    const measure = () => {
      const r = cv.getBoundingClientRect();
      s.vp = { w: Math.max(1, r.width), h: Math.max(1, r.height) };
      s.dpr = window.devicePixelRatio || 1;
      cv.width = Math.round(s.vp.w * s.dpr); cv.height = Math.round(s.vp.h * s.dpr);
      if (!s.userMoved && s.scene) s.cam = fitBoundsIn(s.scene.bounds, s.vp, CHAT_FRAC);
    };
    const frame = (t: number) => {
      s.raf = null;
      if (!s.scene) return;
      const sec = t / 1000, still = reducedMotion();
      // A new scene: units that changed station ride the belt from where they were drawn (none with reduced motion).
      if (s.tweensFor !== s.scene) {
        s.tweens = still ? [] : [...s.tweens, ...diffTweens(s.drawn, s.scene, sec, beltRoute, lineExit)];
        s.tweensFor = s.scene;
      }
      const shown = tweened(s.scene, s.tweens, sec);
      s.tweens = shown.live; s.drawn = shown.scene;
      if (ctx) drawScene(ctx, shown.scene, s.cam, s.vp, { t: sec, dpr: s.dpr, selectedId: s.selectedId, still });
      s.regions = hitRegions(s.scene, s.cam, s.vp);
      if (!document.hidden && (s.scene.animated || s.tweens.length > 0 || s.drag?.moved)) s.kick();
    };
    s.kick = () => { if (s.raf === null && !document.hidden) s.raf = requestAnimationFrame(frame); };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      s.userMoved = true;
      s.cam = zoomAt(s.cam, s.vp, e.clientX - r.left, e.clientY - r.top, e.deltaY);
      s.kick();
    };
    const onVisibility = () => { if (!document.hidden) s.kick(); };
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { measure(); s.kick(); });
    ro?.observe(cv);
    cv.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('visibilitychange', onVisibility);
    s.kick();
    return () => {
      ro?.disconnect();
      cv.removeEventListener('wheel', onWheel);
      document.removeEventListener('visibilitychange', onVisibility);
      if (s.raf !== null) cancelAnimationFrame(s.raf);
      s.raf = null; s.kick = () => {};
    };
  }, [!!scene, show3d]);

  useEffect(() => { loop.current.kick(); }, [scene, selected]);

  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const selectNode = (n: Scene['nodes'][number]) => {
    if (n.select?.kind === 'unit') setSelected(n.select.id);
    else if (n.select?.kind === 'agent') setSelected(`worker:${n.select.ref}`);
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    loop.current.drag = { x: e.clientX, y: e.clientY, cam: loop.current.cam, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const s = loop.current;
    if (!s.drag) {
      // Hovering a 👋 (or the node carrying it) shows the asking sentence.
      const [x, y] = local(e);
      const h = hitTest(s.regions, x, y);
      const n = h ? s.scene?.nodes.find((m) => m.id === h.nodeId) : undefined;
      e.currentTarget.title = n?.wait ? `👋 ${n.wait}` : '';
      return;
    }
    const dx = e.clientX - s.drag.x, dy = e.clientY - s.drag.y;
    if (!s.drag.moved && Math.hypot(dx, dy) > 4) s.drag.moved = true;
    if (s.drag.moved) { s.userMoved = true; s.cam = panBy(s.drag.cam, dx, dy); s.kick(); }
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const s = loop.current;
    const d = s.drag; s.drag = null;
    if (!d || d.moved || !s.scene) return;
    const [x, y] = local(e);
    const h = hitTest(s.regions, x, y);
    const n = h ? s.scene.nodes.find((m) => m.id === h.nodeId) : undefined;
    if (h?.part === 'wait') { onOpenChat(sessionId); return; } // reply in the chat to let it go on
    if (n) selectNode(n);
  };

  const clearDelivered = () => {
    const ids = [...new Set([...clearedIds, ...delivered])];
    saveCleared(sessionId, ids);
    store.set((st) => ({ ...st, lineCleared: { ...st.lineCleared, [sessionId]: ids } }));
    setSelected(null);
  };

  const c = line ? lineCounts(line) : null;
  return (
    <section className={`map wf-view${treeOpen ? ' tree-open' : ''}`} data-testid="workflow-view">
      <div className="map-stage" style={{ ['--wf-chat-w' as string]: chatWidthCss }}>
        {scene && !show3d && (
          <canvas ref={canvasRef} className="map-canvas" data-testid="wf-canvas" aria-label={t('workflow.canvasAria')}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
            onPointerCancel={() => { loop.current.drag = null; }} />
        )}
        {line && show3d && (
          <Suspense fallback={<p className="map-empty">{t('workflow.loading3d')}</p>}>
            <Workflow3D key={hero} hero={hero} line={line} selectedRoot={selectedRoot} onOpenChat={() => onOpenChat(sessionId)} onFallback={setFallback} onFocus={setFocused3d} />
          </Suspense>
        )}
        {fallback && <p className="wf-warning" data-testid="w3d-fallback">{t('workflow.no3d2d', { reason: fallback })}</p>}
        <nav className="map-crumbs" aria-label={t('workflow.locationAria')}>
          <button type="button" data-testid="wf-back" onClick={onBack}>← Chat</button>
          <span aria-hidden>›</span>
          <span className="wf-crumb">Workflow · {session?.title ?? ''}</span>
          <span className="wf-skin" role="group" aria-label={t('workflow.skinAria')}>
            <button type="button" data-testid="wf-skin-2d" aria-pressed={!show3d} onClick={() => pickSkin('2d')}>2D</button>
            <button type="button" data-testid="wf-skin-3d" aria-pressed={show3d} onClick={() => pickSkin('3d')}>3D</button>
          </span>
          {/* Also over the 2D fallback: a Gundam that failed to load can be switched back to the rocket. */}
          {skin === '3d' && (
            <span className="wf-skin wf-hero" role="group" aria-label={t('workflow.modelAria')}>
              {HEROES.map((h) => <button key={h.key} type="button" data-testid={`wf-hero-${h.key}`} aria-pressed={hero === h.key} title={h.label} onClick={() => pickHero(h.key)}>{h.icon}</button>)}
            </span>
          )}
          {line && <StepChain line={line} focused={show3d ? focused3d : null} selectedRoot={selectedRoot} onSelect={setSelected} />}
          {/* Same row as the crumbs: the step chain takes the room between them. */}
          {line && c && (
            <div className="wf-hud">
              <span className="wf-badge" data-testid="wf-mode">{line.mode}</span>
              <span data-testid="wf-summary">{t('workflow.summary', { ideas: c.ideas, rockets: c.rockets, active: c.active })}</span>
              {line.awaiting && (
                <button type="button" className="wf-wait" data-testid="wf-wait" title={line.awaiting.text} onClick={() => onOpenChat(sessionId)}><Wave /> {t('line.subAwaiting')}</button>
              )}
            </div>
          )}
        </nav>
        {chat && <div className="wf-chat" data-testid="wf-chat">{chat}</div>}
        {line?.warning && <p className="wf-warning" data-testid="wf-warning">{line.warning}</p>}
        {!line && <p className="map-empty" data-testid="wf-missing">{t('workflow.missing')}</p>}
        {scene?.empty && <p className="map-empty">{scene.empty}</p>}
      </div>
      <aside className="wf-tree-col" aria-label="Worktree">
        <header>
          {treeOpen && <b>Worktree</b>}
          {treeOpen && (
            <button type="button" className="wf-tree-clear" data-testid="wf-tree-clear" disabled={delivered.length === 0}
              title={t('workflow.hideDelivered')} aria-label={t('workflow.hideDeliveredN', { n: delivered.length })} onClick={clearDelivered}>🧹 {delivered.length}</button>
          )}
          <button type="button" className="ghost-icon" data-testid="wf-tree-toggle" aria-expanded={treeOpen} aria-controls="wf-tree"
            aria-label={treeOpen ? t('workflow.hideTree') : t('workflow.showTree')} onClick={() => setTreeOpen((o) => !o)}>{treeOpen ? '»' : '«'}</button>
        </header>
        {treeOpen && line && <WorkTreePanel line={line} selected={selected} onSelect={setSelected} />}
      </aside>
      {line && selected && (
        <LineUnitPanel line={line} id={selected} onSelect={setSelected} onClose={() => setSelected(null)} onOpenChat={onOpenChat} />
      )}
    </section>
  );
}
