import type { AccountDTO, SessionDTO } from '@af/shared';
import { ctxLevel, ctxPercent } from './ctx.ts';
import { fmtCost, fmtTokens } from './format.ts';

/** Thin status strip above the composer: CTX · tokens · cost · 5h % · model. A missing value hides its item. */
export function HudBar({ session, account }: { session: SessionDTO & { model?: string | null }; account: AccountDTO | null }) {
  const pct = ctxPercent(session.ctxUsed, session.ctxWindow);
  const level = pct != null && session.ctxUsed != null && session.ctxWindow ? ctxLevel(session.ctxUsed, session.ctxWindow) : 'ok';
  const tokensIn = Number.isFinite(session.tokensIn) ? session.tokensIn : 0;
  const tokensOut = Number.isFinite(session.tokensOut) ? session.tokensOut : 0;
  const cost = Number.isFinite(session.costUsd) && session.costUsd > 0 ? fmtCost(session.costUsd) : '';
  const five = account?.fiveHour && Number.isFinite(account.fiveHour.used) ? Math.round(account.fiveHour.used * 100) : null;
  return (
    <div className="hud-bar" data-testid="hud-bar">
      {pct != null && (
        <span className={`hud-item hud-ctx ${level}`} data-testid="hud-ctx" title="Context đã dùng — gần đầy thì gõ /compact">
          CTX {pct}%<i className="hud-meter"><b style={{ width: `${Math.min(100, pct)}%` }} /></i>
        </span>
      )}
      {(tokensIn > 0 || tokensOut > 0) && <span className="hud-item" data-testid="hud-tokens">in {fmtTokens(tokensIn)} / out {fmtTokens(tokensOut)}</span>}
      {cost && <span className="hud-item" data-testid="hud-cost">{cost}</span>}
      {five != null && <span className="hud-item" data-testid="hud-5h" title="Hạn mức 5 giờ của tài khoản">5h {five}%</span>}
      {session.model && <span className="hud-item hud-model" data-testid="hud-model">{session.model}</span>}
    </div>
  );
}
