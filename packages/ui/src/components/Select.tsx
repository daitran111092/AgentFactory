import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import './styles-select.css';

export interface SelectOption {
  value: string;
  label: string;
  /** Hover hint for the option (shown as a native tooltip). */
  title?: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  options: readonly SelectOption[];
  onChange(value: string): void;
  disabled?: boolean;
  /** Goes on the trigger button, so `<label htmlFor>` focuses it. */
  id?: string;
  /** Extra class on the trigger (lets each call site keep its own sizing). */
  className?: string;
  title?: string;
  'aria-label'?: string;
  /** Goes on the hidden native <select>, which mirrors value/options/disabled for tests and forms. */
  'data-testid'?: string;
}

const enabled = (o: SelectOption | undefined) => !!o && !o.disabled;

/** Themed drop-in for <select>: a button + a listbox popover rendered in a portal (so panes with
 *  overflow:hidden don't clip it). A visually hidden native <select> stays in sync underneath — it
 *  carries the test id and keeps `toHaveValue` / `selectOption` / `fireEvent.change` working, the same
 *  trick Radix uses for form participation. Keyboard follows the WAI-ARIA select-only combobox pattern. */
export function Select({ value, options, onChange, disabled, id, className, title, 'aria-label': ariaLabel, 'data-testid': testId }: SelectProps) {
  const uid = useId();
  const listId = `${uid}-list`;
  const optId = (i: number) => `${uid}-opt-${i}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  const typed = useRef({ text: '', at: 0 });

  const selectedIdx = options.findIndex((o) => o.value === value);
  const selected = options[selectedIdx];

  const step = useCallback((from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < options.length; i += dir) if (enabled(options[i])) return i;
    return from;
  }, [options]);
  const first = () => options.findIndex(enabled);
  const last = () => { for (let i = options.length - 1; i >= 0; i--) if (enabled(options[i])) return i; return -1; };

  const show = () => {
    if (disabled) return;
    setActive(enabled(selected) ? selectedIdx : first());
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };
  const commit = (i: number) => {
    const o = options[i];
    if (!enabled(o)) return;
    close();
    if (o.value !== value) onChange(o.value);
  };

  // A disabled select can't stay open (e.g. a settings change went in flight).
  useEffect(() => { if (disabled && open) setOpen(false); }, [disabled, open]);

  // Place the menu under the trigger (or above it when there's no room below), at least as wide as it.
  useLayoutEffect(() => {
    if (!open) { setPos({ visibility: 'hidden' }); return; }
    const place = () => {
      const t = triggerRef.current, m = listRef.current;
      if (!t || !m) return;
      const r = t.getBoundingClientRect();
      const h = m.offsetHeight, w = Math.max(m.offsetWidth, r.width);
      const gap = 4, vh = window.innerHeight, vw = window.innerWidth;
      const below = vh - r.bottom - gap, above = r.top - gap;
      const up = h > below && above > below;
      const left = Math.max(gap, Math.min(r.left, vw - w - gap));
      setPos({
        left, minWidth: r.width,
        ...(up ? { bottom: vh - r.top + gap, maxHeight: above - gap } : { top: r.bottom + gap, maxHeight: below - gap }),
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, options.length]);

  // Outside click or scrolling elsewhere closes it (the anchor would drift away from the menu).
  useEffect(() => {
    if (!open) return;
    const inside = (n: EventTarget | null) => n instanceof Node && (listRef.current?.contains(n) || triggerRef.current?.contains(n));
    const onDown = (e: PointerEvent) => { if (!inside(e.target)) close(false); };
    const onScroll = (e: Event) => { if (!inside(e.target)) close(false); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('scroll', onScroll, true);
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('scroll', onScroll, true); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (open && active >= 0) document.getElementById(optId(active))?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Type-to-find: letters typed within 600ms form one prefix; a repeated single letter cycles. */
  const typeahead = (key: string) => {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > 600 ? key : t.text + key;
    t.at = now;
    const q = t.text.toLowerCase();
    const cycle = q.length > 1 && [...q].every((c) => c === q[0]);
    const needle = cycle ? q[0] : q;
    const start = open ? active : selectedIdx;
    const order = [...options.keys()].map((k) => (k + start + (cycle || q.length === 1 ? 1 : 0) + options.length) % options.length);
    const hit = order.find((i) => enabled(options[i]) && options[i].label.toLowerCase().startsWith(needle));
    if (hit === undefined) return;
    if (open) setActive(hit);
    else if (options[hit].value !== value) onChange(options[hit].value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const k = e.key;
    if (!open) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') { e.preventDefault(); show(); return; }
      if (k === 'Home' || k === 'End') {
        e.preventDefault(); const i = k === 'Home' ? first() : last();
        if (i >= 0 && options[i].value !== value) onChange(options[i].value);
        return;
      }
      if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); typeahead(k); }
      return;
    }
    switch (k) {
      case 'ArrowDown': e.preventDefault(); setActive((a) => step(a, 1)); break;
      case 'ArrowUp': e.preventDefault(); if (e.altKey) commit(active); else setActive((a) => step(a, -1)); break;
      case 'Home': case 'PageUp': e.preventDefault(); setActive(first()); break;
      case 'End': case 'PageDown': e.preventDefault(); setActive(last()); break;
      case 'Enter': case ' ':
        e.preventDefault();
        if (k === ' ' && Date.now() - typed.current.at < 600) { typeahead(' '); break; }
        commit(active); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(); break;
      case 'Tab': commit(active); setOpen(false); break;
      default: if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); typeahead(k); }
    }
  };

  return (
    <span className={`ui-select${open ? ' is-open' : ''}`}>
      <select className="ui-select-native" data-testid={testId} aria-hidden tabIndex={-1} value={value} disabled={disabled}
        onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value} title={o.title} disabled={o.disabled}>{o.label}</option>)}
      </select>
      <button ref={triggerRef} type="button" id={id} className={`ui-select-trigger${className ? ` ${className}` : ''}`}
        role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optId(active) : undefined} aria-label={ariaLabel}
        title={title ?? selected?.title} disabled={disabled}
        onClick={() => (open ? close() : show())} onKeyDown={onKeyDown} onBlur={(e) => { if (open && !listRef.current?.contains(e.relatedTarget)) setOpen(false); }}>
        <span className="ui-select-value">{selected?.label ?? value}</span>
        <svg className="ui-select-chevron" viewBox="0 0 10 6" width="10" height="6" aria-hidden><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && createPortal(
        <ul ref={listRef} id={listId} role="listbox" aria-label={ariaLabel} className="ui-select-menu" style={pos} tabIndex={-1}
          onMouseDown={(e) => e.preventDefault() /* keep focus on the trigger */}>
          {options.map((o, i) => (
            <li key={o.value} id={optId(i)} role="option" aria-selected={i === selectedIdx} aria-disabled={o.disabled || undefined}
              data-value={o.value} title={o.title}
              className={`ui-select-option${i === active ? ' is-active' : ''}${i === selectedIdx ? ' is-selected' : ''}`}
              onMouseMove={() => { if (enabled(o) && i !== active) setActive(i); }}
              onClick={() => commit(i)}>
              <span className="ui-select-check" aria-hidden>{i === selectedIdx ? '✓' : ''}</span>
              <span className="ui-select-label">{o.label}</span>
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </span>
  );
}
