import { t } from '@af/shared';
import type { AccountDTO, SessionDTO, SessionEnvDTO, UsageWindow } from '@af/shared';
import { useEffect, useState, type ReactNode } from 'react';
import type { ChatItem } from '../state/reduce.ts';
import { ctxLevel, ctxPercent } from './ctx.ts';
import {
  agentLines, cacheRemaining, compactions, effortSymbol, fmtCountdown, fmtDuration, fmtElapsed, fmtResetIn, fmtTok, fmtUsd,
  lastTurn, outputSpeed, prettyModel, quotaLevel, sessionTokens, todoSummary, toolActivity,
} from './hud.ts';

const NO_ITEMS: ChatItem[] = [];

interface Props {
  session: SessionDTO & { model?: string | null };
  account: AccountDTO | null;
  items?: readonly ChatItem[];
  projectName?: string | null;
  /** Fallback when there is no env yet: the project root's branch. */
  projectBranch?: string | null;
  env?: SessionEnvDTO | null;
  /** `|`-joined refs of the subagents still running (agent projection). */
  runningAgents?: string;
}

/** Re-render every `ms` (only while mounted). */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

const Meter = ({ pct }: { pct: number }) => <i className="hud-meter"><b style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></i>;
const Sep = () => <span className="hud-sep" aria-hidden="true">│</span>;

/** Joins the present items of a line with separators; a line with none is not rendered. */
function Line({ id, children }: { id: string; children: (ReactNode | false | null | undefined)[] }) {
  const parts = children.filter(Boolean) as ReactNode[];
  if (!parts.length) return null;
  return (
    <div className="hud-line" data-testid={`hud-line-${id}`}>
      {parts.map((p, i) => <span key={i} className="hud-cell">{i > 0 && <Sep />}{p}</span>)}
    </div>
  );
}

function quota(id: string, label: string, title: string, w: UsageWindow | null | undefined, now: number): ReactNode {
  if (!w || !Number.isFinite(w.used)) return null;
  const pct = Math.max(0, Math.min(100, Math.round(w.used * 100)));
  const left = Date.parse(w.resetsAt) - now;
  const reset = Number.isFinite(left) && left > 0 ? fmtResetIn(left) : null;
  if (pct >= 100) {
    return <span className="hud-item bad" data-testid={`hud-${id}`} title={title}>⚠ {label} {t('hud.limitReached')}{reset && ` (${t('hud.resetsIn', { t: reset })})`}</span>;
  }
  return (
    <span className={`hud-item ${quotaLevel(pct)}`} data-testid={`hud-${id}`} title={title}>
      {label} <Meter pct={pct} /> {pct}%{reset && <span className="hud-dim"> ({reset})</span>}
    </span>
  );
}

/** Status strip above the composer, modelled on the claude-hud statusline (spec 2026-11-30-hud):
 *  1 · model, project + git, age, cost, speed, config counts
 *  2 · context, 5h / 7d limits, session tokens, prompt cache, compactions
 *  3 · tools, subagents, todos (only while there is something to show).
 *  A missing value hides its item; an empty line is not rendered. */
export function HudBar({ session, account, items = NO_ITEMS, projectName, projectBranch, env, runningAgents = '' }: Props) {
  const live = session.state === 'running' || session.state === 'waiting';
  const turn = lastTurn(items);
  // Seconds only matter while a countdown / a running agent is on screen; otherwise once a minute (session age).
  const running = new Set(runningAgents ? runningAgents.split('|') : []);
  const fast = live || running.size > 0 || (cacheRemaining(turn, Date.now()) ?? 0) > 0;
  const now = useNow(fast ? 1000 : 60_000);
  const agents = agentLines(items, now, (ref) => running.has(ref));

  // ── line 1
  const effort = effortSymbol(session.effort);
  const model = session.model ? (
    <span className="hud-item hud-model" data-testid="hud-model">[{prettyModel(session.model)}{effort && ` ${effort} ${session.effort}`}]</span>
  ) : null;
  const git = env?.git ?? (projectBranch ? { branch: projectBranch, dirty: false, ahead: 0, behind: 0 } : null);
  const project = (projectName || git) ? (
    <span className="hud-item" data-testid="hud-project">
      {projectName && <span className="hud-project">{projectName}</span>}
      {git && (
        <span className="hud-git" title={t('hud.gitTitle')}>{projectName ? ' ' : ''}git:(<b>{git.branch}</b>{git.dirty ? '*' : ''}
          {git.ahead > 0 && ` ↑${git.ahead}`}{git.behind > 0 && ` ↓${git.behind}`})</span>
      )}
    </span>
  ) : null;
  const created = Date.parse(session.createdAt);
  const age = Number.isFinite(created) ? <span className="hud-item" data-testid="hud-duration" title={t('hud.durationTitle')}>⏱ {fmtDuration(now - created)}</span> : null;
  const cost = Number.isFinite(session.costUsd) && session.costUsd > 0 ? <span className="hud-item" data-testid="hud-cost">{fmtUsd(session.costUsd)}</span> : null;
  const speed = outputSpeed(turn);
  const speedEl = speed != null ? <span className="hud-item" data-testid="hud-speed" title={t('hud.speedTitle')}>out {speed.toFixed(1)} tok/s</span> : null;
  const c = session.vendor === 'claude' ? env?.config : undefined; // Claude's own config files: meaningless for Codex / OpenCode
  const config = c && c.claudeMd + c.rules + c.mcps + c.hooks > 0 ? (
    <span className="hud-item hud-dim" data-testid="hud-config" title={t('hud.configTitle')}>
      {[c.claudeMd && `${c.claudeMd} CLAUDE.md`, c.rules && `${c.rules} rules`, c.mcps && `${c.mcps} MCPs`, c.hooks && `${c.hooks} hooks`].filter(Boolean).join(' · ')}
    </span>
  ) : null;

  // ── line 2
  const pct = ctxPercent(session.ctxUsed, session.ctxWindow);
  const level = pct != null && session.ctxUsed != null && session.ctxWindow ? ctxLevel(session.ctxUsed, session.ctxWindow) : 'ok';
  const cached = session.ctxCached;
  const ctx = pct != null ? (
    <span className={`hud-item hud-ctx ${level}`} data-testid="hud-ctx" title={t('hud.ctxTitle')}>
      {t('hud.context')} <Meter pct={pct} /> {pct}%
      {level === 'bad' && cached != null && session.ctxUsed != null && (
        <span className="hud-dim"> (in {fmtTok(session.ctxUsed - cached)}, cache {fmtTok(cached)})</span>
      )}
    </span>
  ) : null;
  const tok = sessionTokens(items);
  const tokIn = tok.total > 0 ? tok.input : Number.isFinite(session.tokensIn) ? session.tokensIn : 0;
  const tokOut = tok.total > 0 ? tok.output : Number.isFinite(session.tokensOut) ? session.tokensOut : 0;
  const tokTotal = tokIn + tokOut + tok.cache;
  const tokens = tokTotal > 0 ? (
    <span className="hud-item" data-testid="hud-tokens" title={t('hud.tokensTitle')}>
      {t('hud.tokens')} {fmtTok(tokTotal)} <span className="hud-dim">(in {fmtTok(tokIn)}, out {fmtTok(tokOut)}{tok.cache > 0 && `, cache ${fmtTok(tok.cache)}`})</span>
    </span>
  ) : null;
  const left = cacheRemaining(turn, now);
  // Mid-turn every API call refreshes the cache, so the countdown only means something between turns.
  const cache = left != null && !live && session.vendor === 'claude' ? (
    <span className={`hud-item ${left === 0 ? 'hud-dim' : left <= 60_000 ? 'warn' : ''}`} data-testid="hud-cache" title={t('hud.cacheTitle')}>
      {t('hud.cache')} ⏱ {left === 0 ? t('hud.cacheExpired') : fmtCountdown(left)}
    </span>
  ) : null;
  const nCompact = compactions(items);
  const compact = nCompact > 0 ? <span className="hud-item" data-testid="hud-compactions">{t('hud.compactions')} {nCompact}</span> : null;

  // ── line 3
  const tools = toolActivity(items, live);
  const toolsEl = tools.running.length + tools.done.length > 0 ? (
    <span className="hud-item" data-testid="hud-tools">
      {tools.running.map((r, i) => <span key={`r${i}`} className="hud-run">◐ {r.name}{r.target && `: ${r.target}`} </span>)}
      {tools.done.map((d) => (
        <span key={d.name} className={d.errors ? 'hud-err' : 'hud-ok'}>{d.errors ? '✗' : '✓'} {d.name}{d.count > 1 && ` ×${d.count}`} </span>
      ))}
      {tools.more > 0 && <span className="hud-dim">{t('hud.more', { n: tools.more })}</span>}
    </span>
  ) : null;
  const agentsEl = agents.length ? (
    <span className="hud-item" data-testid="hud-agents">
      {agents.map((a) => (
        <span key={a.ref} className={a.running ? 'hud-run' : 'hud-dim'}>
          {a.running ? '◐' : '✓'} {a.kind}{a.model && <span className="hud-dim"> [{a.model}]</span>}: {a.description}
          {a.elapsedMs != null && ` (${fmtElapsed(a.elapsedMs)})`}{' '}
        </span>
      ))}
    </span>
  ) : null;
  const todos = todoSummary(items);
  const todosEl = todos ? (
    todos.current ? <span className="hud-item" data-testid="hud-todos">▸ {todos.current} <span className="hud-dim">({todos.done}/{todos.total})</span></span>
      : todos.done === todos.total ? <span className="hud-item hud-ok" data-testid="hud-todos">✓ {t('hud.todosDone')} ({todos.done}/{todos.total})</span>
        : null
  ) : null;

  return (
    <div className="hud-bar" data-testid="hud-bar">
      <Line id="session">{[model, project, age, cost, speedEl, config]}</Line>
      <Line id="usage">{[ctx, quota('5h', '5h', t('hud.fiveHTitle'), account?.fiveHour, now),
        quota('7d', '7d', t('hud.weekTitle'), account?.week, now), tokens, cache, compact]}</Line>
      <Line id="activity">{[toolsEl, agentsEl, todosEl]}</Line>
    </div>
  );
}
