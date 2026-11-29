import map from './fileIcons.map.json';
import { ICON_BODIES } from './fileIcons.data.ts';

const FILES: Record<string, string> = map.files;
const EXTS: Record<string, string> = map.exts;
const FOLDERS: Record<string, string> = map.folders;
/** Catppuccin icons used outside the file tree; the app's icons come from this one set. */
export const UI_ICONS = map.ui;

/** Exact name first, then the longest dotted suffix ("foo.test.ts" → "test.ts" → "ts"). */
export function fileIconName(name: string): string {
  const lower = name.toLowerCase();
  if (FILES[lower]) return FILES[lower];
  for (let i = lower.indexOf('.', 1); i !== -1; i = lower.indexOf('.', i + 1)) {
    const icon = EXTS[lower.slice(i + 1)];
    if (icon) return icon;
  }
  return 'file';
}

export function folderIconName(name: string, open: boolean): string {
  const base = FOLDERS[name.toLowerCase()] ?? 'folder';
  return open ? `${base}-open` : base;
}

export function FileIcon({ icon }: { icon: string }) {
  return (
    <svg
      className="fs-svg"
      viewBox="0 0 16 16"
      aria-hidden="true"
      data-icon={icon}
      dangerouslySetInnerHTML={{ __html: ICON_BODIES[icon] ?? ICON_BODIES.file! }}
    />
  );
}
