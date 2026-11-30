import { t } from '@af/shared';
import { useState, useRef, useEffect, useLayoutEffect, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { ImageInput, UserInput, Vendor } from '@af/shared';
import { Api, ApiError } from '../api.ts';
import { loadDraft, onFillComposer, saveDraft } from '../state/draft.ts';

type Pasted = ImageInput & { preview: string };
const MAX_IMAGES = 5;
const MAX_BYTES = 5 * 1024 * 1024;

interface SlashCommand {
  name: string;
  description: string;
}

const slashCommandList = (): SlashCommand[] => [
  { name: '/clear', description: t('composer.clearDesc') },
  { name: '/compact', description: t('composer.compactDesc') },
];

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
  /** Session ID — required for /clear (resets the Claude context on the daemon). */
  sessionId?: string;
  /** Shown left of the send button (chat: permission mode + effort). */
  controls?: ReactNode;
  /** `/clear` and `/compact` (Claude only: Codex/OpenCode sessions answer 400 for them). Default true. */
  slashCommands?: boolean;
  /** Draft without a session (empty pane): seeds the text and reports every change. */
  initialText?: string;
  onTextChange?(text: string): void;
}

export function Composer({ placeholder = COMPOSER_PLACEHOLDER.claude, submitLabel = t('composer.send'), onSubmit, autoFocus, onShiftTab, sessionId, controls, slashCommands = true, initialText, onTextChange }: Props) {
  // A session's composer starts from its saved draft and keeps it up to date, so switching away
  // (ChatView remounts per session) and coming back finds the prompt where you left it.
  const [text, setText] = useState(() => (sessionId ? loadDraft(sessionId).text : initialText ?? ''));
  useEffect(() => { if (!sessionId) onTextChange?.(text); }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const [images, setImages] = useState<Pasted[]>(() => (sessionId ? loadDraft(sessionId).images : []));
  // Where the caret was, so coming back resumes typing at the same spot (not at the start).
  const selection = useRef<[number, number] | undefined>(sessionId ? loadDraft(sessionId).selection : undefined);
  useEffect(() => { if (sessionId) saveDraft(sessionId, { text, images, selection: selection.current }); }, [sessionId, text, images]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // showHint is driven by the onChange handler only — not by a useEffect watching text,
  // so explicit dismiss (Escape, item select, submit) isn't overridden by a reactive re-open.
  const [showHint, setShowHint] = useState(false);
  const [selectedHint, setSelectedHint] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Restore the caret once on mount: the saved spot, or the end of a draft kept without one.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || !sessionId || !el.value) return;
    const len = el.value.length;
    const [start, end] = selection.current ?? [len, len];
    el.setSelectionRange(Math.min(start, len), Math.min(end, len));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function onSelect() {
    const el = textareaRef.current;
    if (!el || !sessionId) return;
    selection.current = [el.selectionStart, el.selectionEnd];
    saveDraft(sessionId, { text: el.value, images, selection: selection.current });
  }

  // "Đưa vào khung chat": another part of the chat hands us text; keep what is already typed.
  useEffect(() => {
    if (!sessionId) return;
    return onFillComposer(sessionId, (t) => {
      setText((cur) => (cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n${t}` : t));
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
      });
    });
  }, [sessionId]);

  // Filter slash command hints based on current text
  const filteredCommands = slashCommands && text.startsWith('/')
    ? slashCommandList().filter((c) => c.name.startsWith(text.trim()))
    : [];

  // Derived: only show the dropdown if showHint=true AND there are matching commands
  const hintVisible = showHint && filteredCommands.length > 0;

  // Dismiss on outside click
  useEffect(() => {
    if (!hintVisible) return;
    function onClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowHint(false);
      }
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [hintVisible]);

  const input = (): UserInput => ({ text, images: images.length ? images.map(({ mediaType, dataBase64 }) => ({ mediaType, dataBase64 })) : undefined });
  const empty = !text.trim() && images.length === 0;

  function onChangeText(newText: string) {
    setText(newText);
    // Open the hint whenever the text starts with "/" and there are matches;
    // close it when text no longer matches any command.
    const matches = slashCommands && newText.startsWith('/')
      ? slashCommandList().filter((c) => c.name.startsWith(newText.trim()))
      : [];
    if (matches.length > 0) {
      setShowHint(true);
      setSelectedHint(0);
    } else {
      setShowHint(false);
    }
  }

  function selectCommand(cmd: SlashCommand) {
    setText(cmd.name);
    setShowHint(false);
  }

  async function run(fn: (i: UserInput) => Promise<void>) {
    if (empty || busy) return;
    setBusy(true); setError(null);
    try { await fn(input()); setText(''); setImages([]); }
    catch (e) { setError((e as Error).message || t('composer.sendFailed')); }
    finally { setBusy(false); }
  }

  async function handleSubmit() {
    const trimmed = text.trim();
    setShowHint(false);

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

    if (slashCommands && trimmed === '/compact') {
      // Send verbatim as normal user message — Claude CLI handles /compact
      await run(onSubmit);
      return;
    }

    // Default: send via onSubmit
    await run(onSubmit);
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...e.clipboardData.items].filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter((f): f is File => !!f);
    if (!files.length) return;
    e.preventDefault();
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

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (onShiftTab && e.key === 'Tab' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault(); // keep focus and text; App's Tab toggle ignores shiftKey already
      onShiftTab();
      return;
    }
    if (hintVisible) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedHint((i) => Math.min(i + 1, filteredCommands.length - 1)); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedHint((i) => Math.max(i - 1, 0)); return; }
      if (e.key === 'Escape') { e.preventDefault(); setShowHint(false); return; }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const chosen = filteredCommands[selectedHint];
        if (text.trim() === chosen.name) {
          // Exact match already in input — submit directly
          setShowHint(false);
          void handleSubmit();
        } else {
          // Fill the input with the selected command (user still needs to press Enter to submit)
          selectCommand(chosen);
        }
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void handleSubmit(); }
  }

  return (
    <div className="composer" ref={containerRef}>
      {hintVisible && (
        <ul className="slash-hint" data-testid="slash-hint" role="listbox" aria-label="Slash commands">
          {filteredCommands.map((cmd, i) => (
            <li
              key={cmd.name}
              role="option"
              aria-selected={i === selectedHint}
              className={i === selectedHint ? 'selected' : undefined}
              data-testid={`slash-hint-item-${cmd.name.slice(1)}`}
              onMouseDown={(e) => { e.preventDefault(); selectCommand(cmd); }}
            >
              <b>{cmd.name}</b> <span>{cmd.description}</span>
            </li>
          ))}
        </ul>
      )}
      {images.length > 0 && (
        <div className="thumbs">
          {images.map((img, i) => (
            <figure key={i}><img src={img.preview} alt={t('composer.pastedAlt', { n: i + 1 })} />
              <button type="button" aria-label={t('composer.removeImage')} onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}>×</button></figure>
          ))}
        </div>
      )}
      <textarea ref={textareaRef} data-testid="composer-input" value={text} placeholder={placeholder} autoFocus={autoFocus}
        onChange={(e) => onChangeText(e.target.value)} onSelect={onSelect} onPaste={onPaste} onKeyDown={onKeyDown} rows={3} disabled={busy} />
      <div className="composer-row">
        <span className="hint">{t('composer.hint', { max: MAX_IMAGES })}{onShiftTab ? t('composer.hintShiftTab') : ''}</span>
        {error && <span className="error">{error}</span>}
        {controls}
        <button type="button" className="btn primary" data-testid="composer-send" disabled={empty || busy} onClick={() => void handleSubmit()}>{busy ? t('composer.sending') : submitLabel}</button>
      </div>
    </div>
  );
}
