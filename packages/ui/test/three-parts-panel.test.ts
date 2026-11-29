import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { makePartsPanel } from '../src/three/parts-panel.ts';
import { template as fakeRocket } from './helpers/three-fakes.ts';

describe('parts panel (spec decision 8)', () => {
  it('one mini scene per present cell; holo / final + aura looks; draws with scissor per rect', () => {
    const p = makePartsPanel(fakeRocket());
    p.sync(3, [{ i: 1, look: 'final', active: false, present: true }, { i: 2, look: 'holo', active: true, present: true }, { i: 3, look: 'holo', active: false, present: false }], 0, false);
    const calls: string[] = [];
    const r = { setScissorTest: vi.fn(), setScissor: vi.fn((x, y, w, h) => calls.push(`s${x},${y},${w},${h}`)), setViewport: vi.fn(), render: vi.fn(), autoClear: true, clearDepth: vi.fn() } as unknown as THREE.WebGLRenderer;
    p.draw(r, [{ x: 10, y: 20, w: 100, h: 90 }, { x: 10, y: 118, w: 100, h: 90 }, { x: 10, y: 216, w: 100, h: 90 }], 800);
    expect((r.render as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);           // the absent cell is skipped
    expect(calls[0]).toBe(`s10,${800 - 20 - 90},100,90`);                                 // GL scissor is bottom-left based
    expect(r.autoClear).toBe(true);                                                      // restored after drawing
    p.sync(3, null, 0, false); (r.render as ReturnType<typeof vi.fn>).mockClear(); p.draw(r, [], 800);
    expect((r.render as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
    p.dispose();
  });
});
