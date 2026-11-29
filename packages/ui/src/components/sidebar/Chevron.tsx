/** Expand/collapse chevron: points right when closed, rotates down when open. */
export function Chevron({ open, size = 14 }: { open: boolean; size?: number }) {
  return (
    <svg className={`chev${open ? ' open' : ''}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 3.5L10.5 8L6 12.5" />
    </svg>
  );
}
