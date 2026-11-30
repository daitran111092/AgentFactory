import type { ComponentType } from 'react';
import { loadedSkin, useTheme } from './index.ts';

/** The chosen skin's part, read when the theme is applied (its module is loaded by then); null when it has none. */
function useSkinPart(part: 'Decor' | 'Badge'): ComponentType | undefined {
  return loadedSkin(useTheme())?.[part];
}

/** The chosen theme's background layer. Only that theme is mounted: no DOM, animation or canvas loop for the others. */
export function ThemeDecor() {
  const Decor = useSkinPart('Decor');
  return Decor ? <div className="theme-decor" aria-hidden="true" data-testid="theme-decor"><Decor /></div> : null;
}

/** Crest at the foot of the sidebar, behind its content. */
export function ThemeBadge() {
  const Badge = useSkinPart('Badge');
  return Badge ? <div className="theme-badge" aria-hidden="true"><Badge /></div> : null;
}
