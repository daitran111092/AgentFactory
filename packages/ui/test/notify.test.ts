// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEvent } from '@af/shared';
import { notifyOnEvent } from '../src/notify.ts';
import { store } from '../src/state/store.ts';
import { gate, question, session, uiState } from './helpers/world.ts';

const raised = (interaction: ReturnType<typeof question>): AppEvent => ({ t: 'interaction.raised', interaction } as AppEvent);
const N = vi.fn();
beforeEach(() => {
  N.mockReset();
  vi.stubGlobal('Notification', Object.assign(function (this: unknown, ...a: unknown[]) { N(...a); return { close() {} }; }, { permission: 'granted' }));
  Object.defineProperty(document, 'hidden', { value: true, configurable: true });
  store.set(() => uiState({ sessions: [session('s1')] }));
});
afterEach(() => { vi.unstubAllGlobals(); Object.defineProperty(document, 'hidden', { value: false, configurable: true }); });

describe('notifyOnEvent', () => {
  it('notifies for a question of a known session', () => {
    notifyOnEvent(raised(question('q1', 's1')));
    expect(N).toHaveBeenCalledOnce();
  });
  it('ignores a session-less gate', () => {
    notifyOnEvent(raised(gate('g1', 'P:SLICE-main')));
    expect(N).not.toHaveBeenCalled();
  });
  it('ignores a question of an unknown session', () => {
    notifyOnEvent(raised(question('q1', 'ghost')));
    expect(N).not.toHaveBeenCalled();
  });
});
