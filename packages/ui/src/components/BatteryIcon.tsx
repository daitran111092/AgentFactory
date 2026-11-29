import type { AccountDTO } from '@af/shared';
import { batteryState, usageSummary } from './usageLevel.ts';

/** Cells (count + colour) = 5h window; the rim is always white. Colours come from CSS (.lvl-*). */
export function BatteryIcon({ account, size = 'md', now = Date.now() }: { account: AccountDTO; size?: 'sm' | 'md'; now?: number }) {
  const st = batteryState(account, now);
  const label = usageSummary(account, now);
  const scale = size === 'sm' ? 0.75 : 1;
  return (
    <svg className={`battery cells-${st.cellLevel}`} data-testid="battery"
      data-cells={st.cells} data-cell-level={st.cellLevel}
      role="img" aria-label={label} width={32 * scale} height={18 * scale} viewBox="0 0 32 18">
      <title>{label}</title>
      <rect className="rim" x={1.5} y={1.5} width={25} height={15} rx={3.5} fill="none" strokeWidth={1.5}
        {...(st.cellLevel === 'unknown' ? { strokeDasharray: '3 2' } : {})} />
      <rect className="nub" x={27.5} y={6} width={3} height={6} rx={1} />
      {[0, 1, 2].map((i) => (
        <rect key={i} className={`cell ${i < st.cells ? 'on' : ''}`} x={5 + i * 7} y={5} width={5.5} height={8} rx={1.2} />
      ))}
    </svg>
  );
}
