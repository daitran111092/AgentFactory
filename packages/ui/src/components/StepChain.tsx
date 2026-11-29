import { t } from '@af/shared';
import { memo, useEffect, useMemo, useRef } from 'react';
import type { SessionLineDTO } from '@af/shared';
import { buildWorkTree, type TreeNode } from '../line/work-tree.ts';

/**
 * The branch the chain follows: the one the 3D scene plays (`focused`), else the selected unit's branch,
 * else the latest branch still moving (a current step, not all done), else the latest branch.
 */
export function pickChainRoot(tree: TreeNode[], focused: string | null, selectedRoot: string | null): TreeNode | null {
  const by = (id: string | null) => (id ? tree.find((n) => n.unit.id === id || n.unit.rootId === id) : undefined);
  const moving = (n: TreeNode) => n.steps.some((s) => s.status === 'current') && !n.steps.every((s) => s.status === 'done');
  return by(focused) ?? by(selectedRoot) ?? tree.filter(moving).at(-1) ?? tree.at(-1) ?? null;
}

/** HUD next to the 2D/3D toggle: the followed branch's steps as a hologram circuit; a click selects that branch. Spans: a button holds phrasing content only. */
export const StepChain = memo(function StepChain({ line, focused, selectedRoot, onSelect }:
  { line: SessionLineDTO; focused: string | null; selectedRoot: string | null; onSelect(id: string): void }) {
  const tree = useMemo(() => buildWorkTree(line), [line]);
  const node = pickChainRoot(tree, focused, selectedRoot);
  const box = useRef<HTMLSpanElement>(null);
  const cur = node?.steps.filter((s) => s.status === 'current').at(-1)?.station;
  // Keep the current step in view when the chain overflows (scrolls the chain only, never the page).
  useEffect(() => {
    // No current step (all ✔ or not started): the last ✔, so a delivered branch shows its Ready to launch.
    const el = box.current?.querySelector<HTMLElement>('.wf-chain-step.current') ?? [...(box.current?.querySelectorAll<HTMLElement>('.wf-chain-step.done') ?? [])].at(-1);
    if (!box.current || !el) return;
    box.current.scrollLeft = Math.max(0, el.offsetLeft - box.current.clientWidth / 2 + el.offsetWidth / 2);
  }, [node?.unit.id, cur]);
  if (!node) return null;
  return (
    <button type="button" className="wf-chain" data-testid="wf-chain" title={node.unit.title} aria-label={`${node.unit.title}: ${node.current}`}
      onClick={() => onSelect(node.unit.id)}>
      <i className="wf-chain-dot" style={{ background: node.color, boxShadow: `0 0 6px ${node.color}` }} aria-hidden />
      <span className="wf-chain-steps" role="list" ref={box}>
        {node.steps.map((s, i) => (
          <span role="listitem" key={s.station} className="wf-chain-cell">
            {/* The circuit trace into this step: lit once the line reached it, dashed ahead. */}
            {i > 0 && <i className={`wf-chain-link ${s.status}`} aria-hidden />}
            <span className={`wf-chain-step ${s.status}${s.wait ? ' wait' : ''}`} data-testid={`wf-chain-${s.station}`}
              title={s.wait ? `${s.label} · ${node.wait ?? t('line.subAwaiting')}` : s.label}>
              {s.status === 'done' && <span aria-hidden>✔</span>}{s.label}
            </span>
          </span>
        ))}
      </span>
    </button>
  );
});
