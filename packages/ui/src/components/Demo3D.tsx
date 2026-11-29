import { t as tr } from '@af/shared';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { DEMO_END, DEMO_STEPS, STAGE_GAP, demoLine } from '../three/demo-script.ts';
import { StepChain } from './StepChain.tsx';
import { chatWidthCss } from './wf-layout.ts';
import { reloadForStaleChunk } from '../stale-chunk.ts';
import { loadHero, type Hero } from '../three/hero.ts';
import { isHeroKey } from '../three/heroes.ts';

const Workflow3D = lazy(() => import('./Workflow3D.tsx').catch((e: unknown) => (reloadForStaleChunk(e) ? new Promise<never>(() => {}) : Promise.reject(e))));
const SPEEDS = [1, 2, 4] as const, STAGES = [1, 3, 8] as const;
const TICK = 0.2;
/** `&hero=<key>` in the URL (any HEROES key: rocket / gundam / destiny), else the Workflow's remembered choice. */
const urlHero = (): Hero => { const h = new URLSearchParams(window.location.search).get('hero'); return isHeroKey(h) ? h : loadHero(); };
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * `?demo=3d`: the real 3D skin on a scripted line (demo-script), brainstorm → ready to launch, with no daemon session.
 * The steps sit where the chat would; a jump restarts the scene just before that step so its own scene plays.
 */
export function Demo3D() {
  const [t, setT] = useState(0);
  const [run, setRun] = useState(0);                    // remounts the 3D view: its queues open on the line's present
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(1);
  const [stages, setStages] = useState<number>(1);
  const [focused, setFocused] = useState<string | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [hero] = useState<Hero>(urlHero);
  const end = DEMO_END + (stages - 1) * STAGE_GAP;

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setT((x) => Math.min(end, x + TICK * speed)), TICK * 1000);
    return () => clearInterval(id);
  }, [playing, speed, end]);

  // A new line object only when a unit moves, so the scene queues see one push per step.
  const raw = demoLine(t, stages);
  const key = raw.units.map((u) => `${u.id}:${u.station}:${u.state}:${u.fixRounds ?? 0}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const line = useMemo(() => raw, [key]);
  const restart = (at: number, n = stages) => { setStages(n); setT(Math.max(0, at)); setRun((x) => x + 1); setPlaying(true); setFallback(null); };
  const cur = DEMO_STEPS.filter((s) => s.at <= t).at(-1);

  return (
    <section className="map wf-view demo3d" data-testid="demo3d">
      <div className="map-stage" style={{ ['--wf-chat-w' as string]: chatWidthCss }}>
        <Suspense fallback={<p className="map-empty">{tr('workflow.loading3d')}</p>}>
          <Workflow3D key={`${hero}:${run}`} hero={hero} line={line} speed={playing ? speed : 0} onOpenChat={() => {}} onFallback={setFallback} onFocus={setFocused} />
        </Suspense>
        {fallback && <p className="wf-warning" data-testid="w3d-fallback">{tr('workflow.no3d', { reason: fallback })}</p>}
        <nav className="map-crumbs" aria-label="Demo">
          <span className="wf-crumb">Demo 3D · {fmt(t)} / {fmt(end)}</span>
          <StepChain line={line} focused={focused} selectedRoot={null} onSelect={() => {}} />
        </nav>
        <div className="wf-chat demo3d-panel" data-testid="demo3d-panel">
          <div className="demo3d-controls">
            <button type="button" data-testid="demo3d-play" onClick={() => setPlaying((p) => !p)}>{playing ? tr('workflow.pause') : tr('workflow.play')}</button>
            <button type="button" data-testid="demo3d-restart" onClick={() => restart(0)}>{tr('workflow.replay')}</button>
            <span role="group" aria-label={tr('workflow.speed')}>
              {SPEEDS.map((x) => <button key={x} type="button" aria-pressed={speed === x} data-testid={`demo3d-speed-${x}`} onClick={() => setSpeed(x)}>×{x}</button>)}
            </span>
            <span role="group" aria-label={tr('workflow.stages')}>
              {STAGES.map((n) => <button key={n} type="button" aria-pressed={stages === n} data-testid={`demo3d-stages-${n}`} onClick={() => restart(0, n)}>{n} stage</button>)}
            </span>
          </div>
          <ol className="demo3d-steps">
            {DEMO_STEPS.map((s) => (
              <li key={s.at}>
                <button type="button" data-testid="demo3d-step" aria-current={s === cur ? 'step' : undefined} onClick={() => restart(s.at - 0.5)}>
                  <span>{fmt(s.at)}</span> {s.label}
                </button>
              </li>
            ))}
          </ol>
          <p className="demo3d-note">{tr('workflow.demoNote')}</p>
        </div>
      </div>
    </section>
  );
}
