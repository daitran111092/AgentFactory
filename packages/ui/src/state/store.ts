import { useSyncExternalStore } from 'react';
import { initialState, type UiState } from './reduce.ts';

let state: UiState = initialState;
const subs = new Set<() => void>();

export const store = {
  get: () => state,
  set(fn: (s: UiState) => UiState) {
    const next = fn(state);
    if (next === state) return;
    state = next;
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
};

/** Selector must return a reference stored in state (not a new array/object). */
export function useStore<T>(selector: (s: UiState) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.get()));
}
