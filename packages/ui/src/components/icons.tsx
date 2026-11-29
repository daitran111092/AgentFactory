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
