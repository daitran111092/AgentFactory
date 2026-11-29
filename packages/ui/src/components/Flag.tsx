import { Wave } from './Wave.tsx';

/**
 * A session/project flag in the sidebar: the round "?" badge (an open question) or the waving 👋 (a reply awaited).
 * Hovering it shows a Clear button; its click never reaches the row/header button it sits in.
 */
export function Flag(props: { kind: 'ask' | 'wave'; testId: string; label: string; title?: string; clearLabel: string; onClear: () => void }) {
  const { kind, testId, label, title, clearLabel, onClear } = props;
  return (
    <span className="flag">
      {kind === 'ask'
        ? <span className="ask" data-testid={testId} role="img" aria-label={label} title={title}>?</span>
        : <Wave testId={testId} title={title} label={label} />}
      <span role="button" tabIndex={-1} className="flag-clear" data-testid={`${testId}-clear`}
        onClick={(e) => { e.stopPropagation(); onClear(); }}>✕ {clearLabel}</span>
    </span>
  );
}
