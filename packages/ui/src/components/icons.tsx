// Small stroke icons (14px, currentColor) for low-emphasis inline actions.
const base = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

/** Arrow bending down-left into the composer: "put this prompt back into the chat box". */
export const ReuseIcon = () => <svg {...base}><path d="M13 3v4a3 3 0 0 1-3 3H3" /><path d="M6 7 3 10l3 3" /></svg>;

/** Circular arrow: "send again". */
export const ResendIcon = () => <svg {...base}><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" /><path d="M13.5 2.5v3h-3" /></svg>;

/** Push pin: "keep this message at hand". */
export const PinIcon = () => <svg {...base}><path d="M10 2 14 6l-2.5.8-2.2 2.2.4 3L8 13.5 2.5 8 4 6.3l3 .4 2.2-2.2z" /><path d="M5.2 10.8 2 14" /></svg>;
/** Cross: "close this session". */
export const CloseIcon = () => <svg {...base}><path d="M4 4l8 8M12 4l-8 8" /></svg>;

/** Rounded square: "stop the running turn". */
export const StopIcon = () => <svg {...base}><rect x="4" y="4" width="8" height="8" rx="1.5" /></svg>;

/** Check mark: "mark this session done". */
export const CheckIcon = () => <svg {...base}><path d="M3 8.5 6.5 12 13 4.5" /></svg>;

/** Page with an arrow out: "show this file in the files panel". */
export const OpenFileIcon = () => <svg {...base}><path d="M9 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V8" /><path d="M10 2h4v4" /><path d="M14 2 8 8" /></svg>;

/** Prompt chevron and cursor: the terminal panel. */
export const TerminalIcon = () => <svg {...base}><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="m4.5 6 2 2-2 2" /><path d="M8.5 10.5h3" /></svg>;

/** Two columns, the right one a page: files beside the chat. */
export const SplitFilesIcon = () => <svg {...base}><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M8 2.5v11" /><path d="M10 6h2.5M10 8.5h2.5M10 11h1.5" /></svg>;

/** Chevron: collapse / expand a column (`dir` = the way it points). */
export const ChevronIcon = ({ dir }: { dir: 'left' | 'right' | 'up' | 'down' }) => (
  <svg {...base} style={{ transform: `rotate(${{ right: 0, down: 90, left: 180, up: 270 }[dir]}deg)` }}><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>
);
