import type { Vendor } from '@af/shared';

export interface PaneDraft { text: string; root?: string; vendor?: Vendor }

// An empty pane's half-filled "Session mới": memory only (a reload drops it), keyed by pane id.
const drafts = new Map<string, PaneDraft>();

export const paneDrafts = {
  get: (key: string): PaneDraft | undefined => drafts.get(key),
  set(key: string, d: PaneDraft): void { drafts.set(key, d); },
  drop(key: string): void { drafts.delete(key); },
};
