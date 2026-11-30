import { t, type AppEventBody, type HistoryEntry } from '@af/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Api } from '../api.ts';
import { store, useStore } from '../state/store.ts';
import { groupItems, itemsFromBodies } from '../state/reduce.ts';
import { groupIntoTurns } from '../state/turns.ts';
import { loadNewSessionDefaults } from '../state/settings.ts';
import { Composer } from './Composer.tsx';
import { Transcript } from './Transcript.tsx';
import { fmtAgo } from './usageLevel.ts';

/** Rows rendered before "Show more": ~/.claude/projects can hold thousands of conversations. */
const PAGE = 200;
/** The daemon replays at most this many events (GET /api/history/:id/transcript), so a full page is a tail. */
const TRANSCRIPT_LIMIT = 500;
/** A transcript written this recently may belong to a CLI still running in a terminal. */
const LIVE_MS = 3 * 60_000;

export function fmtWhen(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  if (ms < 24 * 3600_000) return fmtAgo(iso, now);
  const d = Math.floor(ms / (24 * 3600_000));
  return d < 7 ? t('time.daysAgo', { n: d }) : new Date(iso).toLocaleDateString();
}

const baseName = (root: string) => root.replace(/\/+$/, '').split('/').pop() || root;

type How = 'resume' | 'copy';

/** History mode: Claude Code transcripts on this machine (the daemon scans ~/.claude/projects), including
 *  conversations started outside the app. Preview one, then resume it here or start a new one from its tail. */
export function HistoryPane({ onOpened }: { onOpened(sessionId: string): void }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [root, setRoot] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [selected, setSelected] = useState<string | null>(null);
  const projects = useStore((s) => s.projects);
  const sessions = useStore((s) => s.sessions);

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    Api.history()
      .then((list) => { if (alive) setEntries(list); })
      .catch((e: Error) => { if (alive) setLoadError(t('history.loadFailed', { reason: e.message })); });
    return () => { alive = false; };
  }, [reload]);

  const nameByRoot = useMemo(() => new Map(Object.values(projects).map((p) => [p.root, p.name] as const)), [projects]);
  const folderName = (r: string) => nameByRoot.get(r) ?? baseName(r);
  // Newest app session per Claude conversation: that conversation is opened, not resumed a second time.
  const appSession = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of Object.values(sessions).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))) {
      if (s.claudeSessionId) m.set(s.claudeSessionId, s.id);
    }
    return m;
  }, [sessions]);

  const folders = useMemo(() => [...new Set((entries ?? []).map((e) => e.projectRoot))].sort((a, b) => folderName(a).localeCompare(folderName(b))),
    [entries, nameByRoot]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (entries ?? []).filter((e) => (!root || e.projectRoot === root)
      && (!q || e.title.toLowerCase().includes(q) || e.projectRoot.toLowerCase().includes(q)));
  }, [entries, query, root]);
  useEffect(() => setShown(PAGE), [query, root]);
  const entry = entries?.find((e) => e.claudeSessionId === selected) ?? null;

  return (
    <section className="history" data-testid="history-pane">
      <div className="history-list">
        <div className="history-head">
          <h1>{t('history.title')}</h1>
          <button type="button" className="btn xs" data-testid="history-refresh" onClick={() => setReload((n) => n + 1)}>{t('history.refresh')}</button>
        </div>
        <p className="hint">{t('history.intro')}</p>
        <input type="search" data-testid="history-search" aria-label={t('history.search')} placeholder={t('history.search')}
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <select data-testid="history-folder" aria-label={t('history.allFolders')} value={root} onChange={(e) => setRoot(e.target.value)}>
          <option value="">{t('history.allFolders')}</option>
          {folders.map((f) => <option key={f} value={f} title={f}>{folderName(f)}</option>)}
        </select>
        {loadError && <div className="error">{loadError}</div>}
        {entries === null && !loadError && <div className="empty-state">{t('history.loading')}</div>}
        {entries && filtered.length === 0 && <div className="empty-state">{entries.length ? t('history.noMatch') : t('history.empty')}</div>}
        <ul className="history-items">
          {filtered.slice(0, shown).map((e) => (
            <li key={e.claudeSessionId}>
              <button type="button" data-testid="history-item" aria-current={e.claudeSessionId === selected}
                className={`history-item${e.claudeSessionId === selected ? ' on' : ''}`} onClick={() => setSelected(e.claudeSessionId)}>
                <span className="history-item-title">{e.title}</span>
                <span className="history-item-meta">
                  <span title={e.projectRoot}>{folderName(e.projectRoot)}</span>
                  <span>{fmtWhen(e.lastAt)}</span>
                  <span>{e.turns === 1 ? t('history.turnOne') : t('history.turns', { n: e.turns })}</span>
                  {appSession.has(e.claudeSessionId) && <span className="history-badge">{t('history.inApp')}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {filtered.length > shown && (
          <button type="button" className="btn xs" onClick={() => setShown((n) => n + PAGE)}>
            {t('history.showMore', { n: Math.min(PAGE, filtered.length - shown) })}
          </button>
        )}
      </div>
      {entry
        ? <HistoryPreview key={entry.claudeSessionId} entry={entry} folder={folderName(entry.projectRoot)}
            appSessionId={appSession.get(entry.claudeSessionId) ?? null} onOpened={onOpened} />
        : <div className="history-preview empty-state">{t('history.pick')}</div>}
    </section>
  );
}

function HistoryPreview({ entry, folder, appSessionId, onOpened }: {
  entry: HistoryEntry; folder: string; appSessionId: string | null; onOpened(sessionId: string): void;
}) {
  const [bodies, setBodies] = useState<AppEventBody[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [how, setHow] = useState<How>('resume');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    Api.transcript(entry.claudeSessionId)
      .then((b) => { if (alive) setBodies(b); })
      .catch((e: Error) => { if (alive) setError(t('history.transcriptFailed', { reason: e.message })); });
    return () => { alive = false; };
  }, [entry.claudeSessionId]);

  const nodes = useMemo(() => groupItems(itemsFromBodies(bodies ?? [])), [bodies]);
  // Open on the last turn, scrolled to the end — like a chat.
  useEffect(() => {
    if (!bodies) return;
    const last = groupIntoTurns(nodes).at(-1);
    if (last) setExpandedIds(new Set([last.id]));
  }, [bodies]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = scrollRef.current;
    if (el && bodies) el.scrollTop = el.scrollHeight;
  }, [bodies, expandedIds]);

  const maybeLive = !appSessionId && Date.now() - Date.parse(entry.lastAt) < LIVE_MS;

  return (
    <section className="history-preview chat" data-testid="history-preview">
      <header className="chat-head">
        <div>
          <h1 data-testid="history-preview-title">{entry.title}</h1>
          <div className="chat-sub"><small title={entry.projectRoot}>{folder} · {entry.projectRoot} · {fmtWhen(entry.lastAt)}</small></div>
        </div>
      </header>
      <div className="chat-scroll" ref={scrollRef}>
        {error && <div className="error">{error}</div>}
        {!error && bodies === null && <div className="empty-state">{t('chat.loading')}</div>}
        {bodies && bodies.length >= TRANSCRIPT_LIMIT && <p className="hint">{t('history.tail')}</p>}
        {bodies && <Transcript nodes={nodes} expandedIds={expandedIds} setExpandedIds={setExpandedIds} />}
      </div>
      {appSessionId ? (
        <div className="history-continue">
          <p className="hint">{t('history.inAppNote')}</p>
          <button type="button" className="btn primary" data-testid="history-open-session" onClick={() => onOpened(appSessionId)}>{t('history.openSession')}</button>
        </div>
      ) : (
        <div className="history-continue">
          <div className="vendor-toggle" role="radiogroup" aria-label={t('history.how')} data-testid="history-how">
            {(['resume', 'copy'] as const).map((h) => (
              <button key={h} type="button" role="radio" aria-checked={how === h} data-testid={`history-how-${h}`}
                className={`btn xs${how === h ? ' on' : ''}`} title={t(h === 'resume' ? 'history.howResumeHint' : 'history.howCopyHint')}
                onClick={() => setHow(h)}>{t(h === 'resume' ? 'history.howResume' : 'history.howCopy')}</button>
            ))}
          </div>
          <p className="hint">{t(how === 'resume' ? 'history.howResumeHint' : 'history.howCopyHint')}</p>
          {maybeLive && how === 'resume' && <p className="hint warn" data-testid="history-maybe-live">{t('history.maybeLive', { ago: fmtWhen(entry.lastAt) })}</p>}
          <Composer placeholder={t('history.placeholder')} slashCommands={false}
            submitLabel={t(how === 'resume' ? 'history.howResume' : 'session.start')} onSubmit={async (input) => {
              const p = await Api.addProject(entry.projectRoot);
              store.set((s) => (s.projects[p.id] ? s : { ...s, projects: { ...s.projects, [p.id]: p } }));
              const { permissionMode, effort, models } = loadNewSessionDefaults();
              const s = await Api.createSession({
                projectId: p.id, text: input.text, images: input.images, title: entry.title, vendor: 'claude', permissionMode, effort, model: models.claude ?? null,
                ...(how === 'resume' ? { resumeId: entry.claudeSessionId } : { continueFrom: entry.claudeSessionId }),
              });
              onOpened(s.id);
            }} />
        </div>
      )}
    </section>
  );
}
