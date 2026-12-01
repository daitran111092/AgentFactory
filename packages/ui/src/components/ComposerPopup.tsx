import { useEffect, useRef } from 'react';

export interface PopupItem { key: string; label: string; hint?: string; desc?: string; testId: string }

interface Props {
  /** `slash-hint` / `mention-hint`: test id and CSS hook. */
  id: string;
  ariaLabel: string;
  items: PopupItem[];
  selected: number;
  onPick(i: number): void;
  empty?: string;
}

/** The list above the composer for `/commands` and `@files`. Keyboard handling stays in the Composer. */
export function ComposerPopup({ id, ariaLabel, items, selected, onPick, empty }: Props) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const el = list.current?.children[selected] as HTMLElement | undefined;
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);
  return (
    <ul ref={list} className={`composer-popup ${id}`} data-testid={id} role="listbox" aria-label={ariaLabel}>
      {items.length === 0 && empty && <li className="empty" aria-disabled="true">{empty}</li>}
      {items.map((it, i) => (
        <li key={it.key} role="option" aria-selected={i === selected} className={i === selected ? 'selected' : undefined}
          data-testid={it.testId} onMouseDown={(e) => { e.preventDefault(); onPick(i); }}>
          <b>{it.label}</b>{it.hint ? <i>{it.hint}</i> : null}{it.desc ? <span>{it.desc}</span> : null}
        </li>
      ))}
    </ul>
  );
}
