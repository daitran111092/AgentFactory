import type { ComponentType } from 'react';

/**
 * What a skin module (skins/<id>/<id>.ts[x]) default-exports. Importing the module also brings in its CSS, so a skin
 * costs nothing until it is chosen: the registry in index.ts loads it then, and only then.
 */
export interface Skin {
  /** Full-window background layer, behind the app. */
  Decor?: ComponentType;
  /** Crest in the sidebar, behind its content. */
  Badge?: ComponentType;
}
