import { useCallback, useEffect, useState, type RefObject } from 'react';

/**
 * Fullscreen for one element. Uses the browser Fullscreen API when it exists (Esc is handled by the browser);
 * otherwise falls back to a full-window overlay (`overlay` true → the caller adds a class) that Esc closes.
 */
export function useFullscreen(ref: RefObject<HTMLElement>): { full: boolean; overlay: boolean; toggle(): void; exit(): void } {
  const [native, setNative] = useState(false);
  const [overlay, setOverlay] = useState(false);

  useEffect(() => {
    const sync = () => setNative(!!ref.current && document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, [ref]);

  useEffect(() => {
    if (!overlay) return;
    // Focus the box so Esc reaches us until the user clicks into an HTML page (an iframe keeps its own keys).
    ref.current?.focus();
    // Bubble phase and only an Esc nobody handled: a dialog / Quick Open above us closes itself first.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setOverlay(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay, ref]);

  const exit = useCallback(() => {
    if (ref.current && document.fullscreenElement === ref.current) void document.exitFullscreen?.();
    setOverlay(false);
  }, [ref]);

  const toggle = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (native || overlay) { exit(); return; }
    if (typeof el.requestFullscreen === 'function') el.requestFullscreen().catch(() => setOverlay(true));
    else setOverlay(true);
  }, [ref, native, overlay, exit]);

  // Leaving the view (unmount, e.g. tab switch or Mã) must not leave the browser in fullscreen.
  // React clears ref.current before this cleanup runs, so hold on to the element.
  useEffect(() => {
    const el = ref.current;
    return () => { if (el && document.fullscreenElement === el) void document.exitFullscreen?.(); };
  }, [ref]);

  return { full: native || overlay, overlay, toggle, exit };
}
