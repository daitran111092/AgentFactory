import { t } from '@af/shared';
import { useState, useRef, useEffect, useLayoutEffect, useMemo, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { ImageInput, SlashCommandDTO, UserInput, Vendor } from '@af/shared';
import { Api, ApiError } from '../api.ts';
import { loadDraft, onFillComposer, saveDraft } from '../state/draft.ts';
import { blobsLoaded, loadBlobs, markBlobsLoaded, saveBlobs } from '../state/draftStore.ts';
import { useStore } from '../state/store.ts';
import { rankFiles } from '../files/fuzzy.ts';
import { ComposerPopup, type PopupItem } from './ComposerPopup.tsx';
import {
  expandPastes, lineCount, mentionOf, nextPasteId, pasteToken, prunePastes, relativeTo, replaceRange, shouldCollapse, sizeLabel, triggerAt,
} from './composerText.ts';

type Pasted = ImageInput & { preview: string };
const MAX_IMAGES = 5;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 50;
const NO_PASTES: Record<string, string> = {};

interface AppCommand { name: string; description: string }
/** Handled by the app itself (`/clear`) or always offered (`/compact`); listed before the CLI's own commands. */
const appCommands = (): AppCommand[] => [
  { name: 'clear', description: t('composer.clearDesc') },
  { name: 'compact', description: t('composer.compactDesc') },
];
const APP_NAMES = new Set(['clear', 'compact']);

// Lists fetched once per page and shared by every composer: a project's commands before its session has started,
// and the files of a cwd for `@` mentions.
const projectCommandsCache = new Map<string, Promise<SlashCommandDTO[]>>();
function projectCommands(projectId: string): Promise<SlashCommandDTO[]> {
  let p = projectCommandsCache.get(projectId);
  if (!p) {
    // An empty list is a failed / timed-out probe (the daemon doesn't cache it either): ask again next time.
    p = Api.projectCommands(projectId).then(
      (r) => { if (!r.commands.length) projectCommandsCache.delete(projectId); return r.commands; },
      () => { projectCommandsCache.delete(projectId); return []; });
    projectCommandsCache.set(projectId, p);
  }
  return p;
}
const filesCache = new Map<string, Promise<string[]>>();
function filesOf(cwd: string): Promise<string[]> {
  let p = filesCache.get(cwd);
  if (!p) {
    p = Api.fsFiles(cwd).then((r) => r.files, () => { filesCache.delete(cwd); return []; });
    filesCache.set(cwd, p);
    // A file list goes stale; refetch on the next `@` after a minute.
    setTimeout(() => { if (filesCache.get(cwd) === p) filesCache.delete(cwd); }, 60_000);
  }
  return p;
}
/** Test helper. */
export function clearComposerCachesForTest(): void { projectCommandsCache.clear(); filesCache.clear(); }

declare global {
  interface Window { afDesktop?: { pickFolder?: () => Promise<string | null>; pathForFile?: (f: File) => string } }
}

export const COMPOSER_PLACEHOLDER: Record<Vendor, string> = {
  get claude() { return t('composer.placeholderClaude'); },
  get codex() { return t('composer.placeholderCodex'); },
  get opencode() { return t('composer.placeholderOpencode'); },
};

interface Props {
  placeholder?: string;
  submitLabel?: string;
  onSubmit(input: UserInput): Promise<void>;
  autoFocus?: boolean;
  /** Shift+Tab inside the textarea (chat only: cycles the permission mode). Plain Tab is never intercepted. */
  onShiftTab?: () => void;
  /** Session ID — required for /clear (resets the Claude context on the daemon), drafts and prompt history. */
  sessionId?: string;
  /** Project of the session (or of a new session): its slash commands before the session has reported its own. */
  projectId?: string;
  /** Working directory: `@` file mentions list its files; dropped files inside it become relative paths. */
  cwd?: string;
  /** Claude is working on a turn: a message sent now waits for it (shown in the hint line). */
  running?: boolean;
  /** Shown left of the send button (chat: permission mode + effort). */
  controls?: ReactNode;
  /** Slash commands (Claude only: Codex/OpenCode sessions answer 400 for `/clear` and `/compact`). Default true. */
  slashCommands?: boolean;
  /** Draft without a session (empty pane): seeds the text and reports every change. */
  initialText?: string;
  onTextChange?(text: string): void;
}

const EMPTY_USER: string[] = [];

export function Composer({ placeholder = COMPOSER_PLACEHOLDER.claude, submitLabel = t('composer.send'), onSubmit, autoFocus, onShiftTab, sessionId, projectId, cwd, running, controls, slashCommands = true, initialText, onTextChange }: Props) {
  // A session's composer starts from its saved draft and keeps it up to date, so switching away
  // (ChatView remounts per session) and coming back finds the prompt where you left it.
  const [text, setText] = useState(() => (sessionId ? loadDraft(sessionId).text : initialText ?? ''));
  useEffect(() => { if (!sessionId) onTextChange?.(text); }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const [images, setImages] = useState<Pasted[]>(() => (sessionId ? loadDraft(sessionId).images : []));
  const [pastes, setPastes] = useState<Record<string, string>>(() => (sessionId ? loadDraft(sessionId).pastes ?? NO_PASTES : NO_PASTES));
  // Where the caret was, so coming back resumes typing at the same spot (not at the start).
  const selection = useRef<[number, number] | undefined>(sessionId ? loadDraft(sessionId).selection : undefined);
  // After a reload the images / paste blocks are only on disk: bring them back once, and don't write the (still
  // empty) state over them before that.
  // A session is read from disk once per page (blobsLoaded); a composer unmounted before the read finished leaves
  // it unread, so the next mount tries again instead of writing its empty state over the record.
  const fromDisk = useRef(!!sessionId && !blobsLoaded(sessionId));
  const blobsReady = useRef(!fromDisk.current);
  useEffect(() => {
    if (!sessionId || !fromDisk.current) return;
    let live = true;
    void loadBlobs(sessionId).then((b) => {
      if (!live) return;
      markBlobsLoaded(sessionId);
      blobsReady.current = true;
      if (!b) return;
      setImages((cur) => (cur.length ? cur : b.images));
      setPastes((cur) => (Object.keys(cur).length ? cur : b.pastes));
    });
    return () => { live = false; };
  }, [sessionId]);
  useEffect(() => {
    if (!sessionId) return;
    saveDraft(sessionId, { text, images, selection: selection.current, pastes });
    if (blobsReady.current) saveBlobs(sessionId, { images, pastes });
  }, [sessionId, text, images, pastes]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caret, setCaret] = useState(0);
  // The popup is opened by typing only — not by a reactive effect on text, so an explicit dismiss (Escape, pick,
  // submit) isn't overridden by a re-open.
  const [popupOpen, setPopupOpen] = useState(false);
  const [selected, setSelected] = useState(0);
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);

  // Restore the caret once on mount: the saved spot, or the end of a draft kept without one.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || !sessionId || !el.value) return;
    const len = el.value.length;
    const [start, end] = selection.current ?? [len, len];
    el.setSelectionRange(Math.min(start, len), Math.min(end, len));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-grow: follow the content from the CSS min-height up to its max-height (then it scrolls).
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight) el.style.height = `${el.scrollHeight + 2}px`;
    if (pendingCaret.current !== null) {
      const c = pendingCaret.current;
      pendingCaret.current = null;
      el.focus();
      el.setSelectionRange(c, c);
      setCaret(c);
    }
  }, [text]);

  /** New text with the caret at `at`; works when the text doesn't change too (the layout effect wouldn't run). */
  function setTextAt(next: string, at: number) {
    if (next === textareaRef.current?.value) {
      const el = textareaRef.current;
      el.focus();
      el.setSelectionRange(at, at);
      setCaret(at);
      return;
    }
    pendingCaret.current = at;
    setText(next);
  }

  function onSelect() {
    const el = textareaRef.current;
    if (!el) return;
    setCaret(el.selectionStart);
    if (popupOpen && !triggerAt(el.value, el.selectionStart)) setPopupOpen(false);
    if (!sessionId) return;
    selection.current = [el.selectionStart, el.selectionEnd];
    saveDraft(sessionId, { text: el.value, images, selection: selection.current, pastes });
  }

  // "Đưa vào khung chat": another part of the chat hands us text; keep what is already typed.
  useEffect(() => {
    if (!sessionId) return;
    return onFillComposer(sessionId, (t) => {
      setText((cur) => {
        const next = cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n${t}` : t;
        pendingCaret.current = next.length;
        return next;
      });
    });
  }, [sessionId]);

  // ---- Popup: /commands and @files ------------------------------------------------------------------------
  const trigger = popupOpen ? triggerAt(text, caret) : null;
  const slashOn = slashCommands && trigger?.kind === 'slash';
  const mentionOn = !!cwd && trigger?.kind === 'mention';

  const liveCommands = useStore((s) => (sessionId ? s.commands[sessionId] : undefined));
  // Keyed by what they were fetched for: a new-session composer can switch project / folder while open.
  const [fetched, setFetched] = useState<{ projectId: string; commands: SlashCommandDTO[] } | null>(null);
  const fetchedCommands = fetched && fetched.projectId === projectId ? fetched.commands : null;
  useEffect(() => {
    if (!slashOn || liveCommands?.length || !projectId || fetchedCommands) return;
    let live = true;
    void projectCommands(projectId).then((commands) => { if (live) setFetched({ projectId, commands }); });
    return () => { live = false; };
  }, [slashOn, liveCommands, projectId, fetchedCommands]);
  const cliCommands = liveCommands?.length ? liveCommands : fetchedCommands ?? [];

  const [fileList, setFileList] = useState<{ cwd: string; files: string[] } | null>(null);
  const files = fileList && fileList.cwd === cwd ? fileList.files : null;
  useEffect(() => {
    if (!mentionOn || !cwd) return;
    let live = true;
    void filesOf(cwd).then((f) => { if (live) setFileList({ cwd, files: f }); });
    return () => { live = false; };
  }, [mentionOn, cwd]);

  const popupItems = useMemo<(PopupItem & { insert: string })[]>(() => {
    if (!trigger) return [];
    if (trigger.kind === 'slash') {
      if (!slashCommands) return [];
      const all = [...appCommands().map((c) => ({ ...c, argumentHint: '' })), ...cliCommands.filter((c) => !APP_NAMES.has(c.name))];
      const byName = new Map(all.map((c) => [c.name, c]));
      const ranked = trigger.query ? rankFiles(trigger.query, [...byName.keys()], MAX_ROWS).map((m) => byName.get(m.path)!) : all.slice(0, MAX_ROWS);
      return ranked.map((c) => ({
        key: c.name, label: `/${c.name}`, hint: c.argumentHint || undefined, desc: c.description, testId: `slash-hint-item-${c.name}`,
        insert: APP_NAMES.has(c.name) ? `/${c.name}` : `/${c.name} `,
      }));
    }
    if (!cwd || !files) return [];
    return rankFiles(trigger.query, files, MAX_ROWS).map((m, i) => ({
      key: m.path, label: m.path, testId: `mention-hint-item-${i}`, insert: `${mentionOf(m.path)} `,
    }));
  }, [trigger?.kind, trigger?.query, slashCommands, cliCommands, cwd, files]); // eslint-disable-line react-hooks/exhaustive-deps

  const popupVisible = slashOn ? popupItems.length > 0 : mentionOn;
  const sel = Math.min(selected, Math.max(popupItems.length - 1, 0));

  useEffect(() => {
    if (!popupVisible) return;
    function onClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setPopupOpen(false);
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [popupVisible]);

  function pick(i: number) {
    const it = popupItems[i];
    if (!it || !trigger) return;
    const r = replaceRange(text, trigger.start, trigger.end, it.insert);
    setTextAt(r.text, r.caret);
    setPopupOpen(false);
  }

  // ---- History: ↑/↓ through this session's earlier prompts -----------------------------------------------
  const sentHere = useRef<string[]>([]);
  const transcript = useStore((s) => (sessionId ? s.items[sessionId] : undefined));
  const transcriptPrompts = useMemo(
    () => (transcript ? transcript.flatMap((i) => (i.kind === 'user' ? [i.text] : [])) : EMPTY_USER), [transcript]);
  const history = useMemo(() => {
    const out: string[] = [];
    for (const p of [...transcriptPrompts, ...sentHere.current]) if (p.trim() && out[out.length - 1] !== p) out.push(p);
    return out;
  }, [transcriptPrompts, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const histIdx = useRef<number | null>(null);
  const histDraft = useRef('');

  function recall(dir: -1 | 1): boolean {
    if (!history.length) return false;
    let idx = histIdx.current;
    if (idx === null) {
      if (dir === 1) return false;
      histDraft.current = text;
      idx = history.length;
    }
    const next = idx + dir;
    if (next < 0) return true; // oldest reached: stay
    histIdx.current = next >= history.length ? null : next;
    const value = next >= history.length ? histDraft.current : history[next];
    setTextAt(value, value.length);
    return true;
  }

  // ---- Sending --------------------------------------------------------------------------------------------
  const expanded = expandPastes(text, pastes);
  const empty = !expanded.trim() && images.length === 0;

  function onChangeText(newText: string, caretAt: number) {
    setText(newText);
    setCaret(caretAt);
    histIdx.current = null;
    setPastes((cur) => prunePastes(newText, cur));
    if (error) setError(null);
    if (triggerAt(newText, caretAt)) { setPopupOpen(true); setSelected(0); } else setPopupOpen(false);
  }

  async function run(fn: (i: UserInput) => Promise<void>) {
    if (empty || busy) return;
    // What is sent now; anything typed while the request is in flight stays in the box.
    const sentText = text, sentImages = images, sentPastes = pastes;
    const input: UserInput = { text: expandPastes(sentText, sentPastes), images: sentImages.length ? sentImages.map(({ mediaType, dataBase64 }) => ({ mediaType, dataBase64 })) : undefined };
    setBusy(true); setError(null); setPopupOpen(false); histIdx.current = null;
    try {
      await fn(input);
      if (input.text.trim()) sentHere.current = [...sentHere.current, input.text];
      // Typed on after the sent text ⇒ keep only the new part; edited it some other way ⇒ keep it all.
      const rest = (cur: string) => (cur.startsWith(sentText) ? cur.slice(sentText.length).replace(/^\s+/, '') : cur);
      const left = rest(textareaRef.current?.value ?? sentText);
      setText(left);
      setImages((cur) => cur.filter((img) => !sentImages.includes(img)));
      setPastes((cur) => prunePastes(left, cur === sentPastes ? NO_PASTES : cur));
    } catch (e) { setError((e as Error).message || t('composer.sendFailed')); }
    finally { setBusy(false); }
  }

  async function handleSubmit() {
    const trimmed = text.trim();
    setPopupOpen(false);

    if (slashCommands && trimmed === '/clear') {
      if (!sessionId) { setText(''); return; }
      if (busy) return;
      // The daemon resets the conversation; the transcript gets a divider from session.cleared.
      setBusy(true); setError(null);
      try { await Api.clearSession(sessionId); setText(''); }
      catch (e) { setError(e instanceof ApiError && e.status === 409 ? t('session.busyClear') : (e as Error).message || t('composer.clearFailed')); }
      finally { setBusy(false); }
      return;
    }
    // Everything else, `/compact` and the CLI's own commands included, goes verbatim to the CLI.
    await run(onSubmit);
  }

  // ---- Paste / drop ---------------------------------------------------------------------------------------
  function addImageFiles(files: File[]) {
    for (const f of files) {
      if (f.size > MAX_BYTES) { setError(t('composer.imageTooBig', { name: f.name || '' })); continue; }
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        setImages((cur) => (cur.length >= MAX_IMAGES ? cur : [...cur, { mediaType: f.type, dataBase64: url.slice(url.indexOf(',') + 1), preview: url }]));
      };
      reader.readAsDataURL(f);
    }
  }

  function insertAtSelection(insert: string, extra?: (next: string) => void) {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? text.length, end = el?.selectionEnd ?? text.length;
    const r = replaceRange(text, start, end, insert);
    setTextAt(r.text, r.caret);
    histIdx.current = null;
    extra?.(r.text);
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const imgs = [...e.clipboardData.items].filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter((f): f is File => !!f);
    if (imgs.length) { e.preventDefault(); addImageFiles(imgs); return; }
    const pasted = e.clipboardData.getData('text/plain');
    if (!pasted || !shouldCollapse(pasted)) return;
    // A long paste becomes one `[Pasted #n · L lines]` token; it is expanded back on send.
    e.preventDefault();
    const id = nextPasteId(pastes);
    insertAtSelection(pasteToken(id, lineCount(pasted)));
    setPastes((cur) => ({ ...cur, [id]: pasted }));
  }

  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');
  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dragging) setDragging(true);
  }
  function onDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!containerRef.current?.contains(e.relatedTarget as Node | null)) setDragging(false);
  }
  function onDrop(e: DragEvent<HTMLDivElement>) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(false);
    const dropped = [...e.dataTransfer.files];
    addImageFiles(dropped.filter((f) => f.type.startsWith('image/')));
    const others = dropped.filter((f) => !f.type.startsWith('image/'));
    if (!others.length) return;
    const pathFor = window.afDesktop?.pathForFile;
    const paths = pathFor ? others.map((f) => { try { return pathFor(f); } catch { return ''; } }).filter(Boolean) : [];
    if (!paths.length) { setError(t('composer.dropDesktopOnly')); return; }
    const before = textareaRef.current?.selectionStart ?? text.length;
    const lead = before > 0 && !/\s$/.test(text.slice(0, before)) ? ' ' : '';
    insertAtSelection(`${lead}${paths.map((p) => mentionOf(relativeTo(cwd, p))).join(' ')} `);
  }

  // ---- Keys -----------------------------------------------------------------------------------------------
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (onShiftTab && e.key === 'Tab' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault(); // keep focus and text; App's Tab toggle ignores shiftKey already
      onShiftTab();
      return;
    }
    if (popupVisible) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelected(Math.min(sel + 1, popupItems.length - 1)); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelected(Math.max(sel - 1, 0)); return; }
      if (e.key === 'Escape') { e.preventDefault(); setPopupOpen(false); return; }
      const chosen = popupItems[sel];
      if (chosen && ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey))) {
        e.preventDefault();
        // Enter on a command already typed in full: send it (e.g. `/clear` ⏎).
        if (e.key === 'Enter' && trigger?.kind === 'slash' && text.trim() === chosen.insert.trim()) { void handleSubmit(); return; }
        pick(sel);
        return;
      }
    }
    const el = e.currentTarget;
    const noMods = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (noMods && e.key === 'ArrowUp' && (text === '' || histIdx.current !== null) && !el.value.slice(0, el.selectionStart).includes('\n')) {
      if (recall(-1)) { e.preventDefault(); return; }
    }
    if (noMods && e.key === 'ArrowDown' && histIdx.current !== null && !el.value.slice(el.selectionEnd).includes('\n')) {
      if (recall(1)) { e.preventDefault(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void handleSubmit(); }
  }

  const size = sizeLabel(expanded.length);

  const helpHint = `${t('composer.hint', { max: MAX_IMAGES })}${onShiftTab ? t('composer.hintShiftTab') : ''}`;
  return (
    <div className={dragging ? 'composer dragging' : 'composer'} ref={containerRef} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {popupVisible && slashOn && (
        <ComposerPopup id="slash-hint" ariaLabel={t('composer.commandsLabel')} items={popupItems} selected={sel} onPick={pick} />
      )}
      {popupVisible && mentionOn && (
        <ComposerPopup id="mention-hint" ariaLabel={t('composer.filesLabel')} items={popupItems} selected={sel} onPick={pick}
          empty={files ? t('composer.filesEmpty') : t('composer.filesLoading')} />
      )}
      {images.length > 0 && (
        <div className="thumbs">
          {images.map((img, i) => (
            <figure key={i}><img src={img.preview} alt={t('composer.pastedAlt', { n: i + 1 })} />
              <button type="button" aria-label={t('composer.removeImage')} onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}>×</button></figure>
          ))}
        </div>
      )}
      <textarea ref={textareaRef} data-testid="composer-input" value={text} placeholder={placeholder} autoFocus={autoFocus} rows={3} aria-busy={busy}
        onChange={(e) => onChangeText(e.target.value, e.target.selectionStart ?? e.target.value.length)} onSelect={onSelect} onPaste={onPaste} onKeyDown={onKeyDown} />
      <div className="composer-row">
        {/* One line (full text on hover); the how-to part steps aside once there is text, the running note stays. */}
        <span className="hint" title={running ? t('composer.hintRunning') : helpHint}>
          {running ? <span className="hint-running" data-testid="composer-running">{t('composer.hintRunning')}</span>
            : text.trim() === '' && <span data-testid="composer-hint">{helpHint}</span>}
        </span>
        {size && <span className="size" data-testid="composer-size">{size}</span>}
        {error && <span className="error">{error}</span>}
        {controls}
        <button type="button" className="btn primary" data-testid="composer-send" disabled={empty || busy} onClick={() => void handleSubmit()}>{busy ? t('composer.sending') : submitLabel}</button>
      </div>
    </div>
  );
}
