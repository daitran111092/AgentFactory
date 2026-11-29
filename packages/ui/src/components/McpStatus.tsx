import { t } from '@af/shared';
import { useEffect, useState } from 'react';
import type { McpServerDTO, McpServerStatus } from '@af/shared';
import { Api } from '../api.ts';
import { FileIcon, UI_ICONS } from '../files/fileIcons.tsx';

type Level = 'ok' | 'warn' | 'bad';
const LEVEL: Record<string, Level> = { connected: 'ok', failed: 'bad' };
const label = (s: string): string => ({ connected: t('mcp.status.connected'), failed: t('mcp.status.failed'), 'needs-auth': t('mcp.status.needsAuth'), pending: t('mcp.status.pending') } as Record<string, string>)[s] ?? s;

/** Topbar chips for the open session's MCP servers. Laid out right-to-left: the first server sits next to
 *  the MCP button and the row grows leftwards (clipped on the left when it runs out of room). The trailing MCP button opens the
 *  session's server list (project + global, see /api/sessions/:id/mcp): a red row offers Đăng nhập or Kết nối lại.
 *  The button stays even when the session has no servers. */
export function McpStatus({ servers, sessionId, logins = {} }: { servers: McpServerStatus[]; sessionId?: string; logins?: Record<string, { state: 'running' | 'ok' | 'failed'; error?: string }> }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<McpServerDTO[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [rowErr, setRowErr] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<string | null>(null);
  const msg = (e: unknown, d: string) => (e instanceof Error && e.message ? e.message : d);
  useEffect(() => {
    setLoadErr(null); setRows([]); setLoaded(false); setRowErr({}); setPicked(null);
    if (!open || !sessionId) return;
    let live = true;
    Api.mcpServers(sessionId).then((r) => { if (live) { setRows(r); setLoaded(true); } }, (e) => live && setLoadErr(msg(e, t('mcp.loadFailed'))));
    return () => { live = false; };
  }, [open, sessionId]);
  const status = new Map(servers.map((m) => [m.name, m.status]));
  const act = (r: McpServerDTO, kind: 'login' | 'reconnect') => {
    setRowErr(({ [r.name]: _x, ...o }) => o);
    const p: Promise<unknown> = kind === 'login' ? Api.mcpLogin(sessionId!, r.name) : Api.mcpReconnect(sessionId!, r.name);
    p.catch((e) => setRowErr((o) => ({ ...o, [r.name]: msg(e, kind === 'login' ? t('mcp.loginErr') : t('mcp.reconnectErr')) })));
  };
  const row = (r: McpServerDTO) => {
    const st = status.get(r.name);
    const level: Level = st === 'connected' ? 'ok' : st === 'pending' ? 'warn' : 'bad';
    const login = r.url ? logins[r.url] ?? (r.state ? { state: r.state, error: r.error } : undefined) : undefined;
    return (
      <div key={r.name} className="mcp-row" data-testid="mcp-row" data-name={r.name} data-level={level}
        title={`MCP ${r.name}: ${st ? label(st) : t('mcp.notConnected')}`} onClick={() => level === 'bad' && setPicked((p) => (p === r.name ? null : r.name))}>
        <span className="mcp-row-name"><i className="mcp-dot" aria-hidden="true" />{r.name}</span>
        {login?.state === 'ok' && <span>✓</span>}
        {login?.state === 'running' && <small>{t('mcp.loggingIn')}</small>}
        {login?.state === 'failed' && <small className="mcp-err">{login.error}</small>}
        {rowErr[r.name] && <small className="mcp-err" data-testid="mcp-row-error" role="alert">{rowErr[r.name]}</small>}
        {picked === r.name && level === 'bad' && (
          // A login-capable server may also just be down (logged in, server failed) — so it gets Kết nối lại too.
          <span className="mcp-actions">
            {r.action === 'login' && (
              <button type="button" className="btn ghost" data-testid="mcp-action" disabled={login?.state === 'running'}
                onClick={(e) => { e.stopPropagation(); act(r, 'login'); }}>{t('mcp.login')}</button>
            )}
            <button type="button" className="btn ghost" data-testid="mcp-action"
              onClick={(e) => { e.stopPropagation(); act(r, 'reconnect'); }}>{t('mcp.reconnect')}</button>
          </span>
        )}
      </div>
    );
  };
  const groups: [string, string, McpServerDTO[]][] = [
    ['project', t('mcp.project'), rows.filter((r) => r.scope !== 'user')],
    ['user', 'Global', rows.filter((r) => r.scope === 'user')],
  ];
  const ok = servers.filter((m) => m.status === 'connected').length;
  return (
    <div className="mcp-wrap">
      {servers.length > 0 && (
        <div className="mcp-status" data-testid="mcp-status" role="group" aria-label={t('mcp.groupLabel', { ok, n: servers.length })}>
          {servers.map((m) => (
            <span key={m.name} className="mcp-chip" data-testid="mcp-chip" data-level={LEVEL[m.status] ?? 'warn'}
              title={`MCP ${m.name}: ${label(m.status)}`}>
              <i className="mcp-dot" aria-hidden="true" />{m.name}
            </span>
          ))}
        </div>
      )}
      <button type="button" className="btn ghost mcp-gear" data-testid="mcp-toggle" aria-expanded={open}
        title="MCP" aria-label="MCP" onClick={() => setOpen((v) => !v)}><FileIcon icon={UI_ICONS.mcp} /></button>
      {open && (
        <div className="mcp-pop" data-testid="mcp-pop" role="dialog" aria-label="MCP">
          {!sessionId && <small>{t('hud.noSession')}</small>}
          {loaded && rows.length === 0 && <small>{t('mcp.none')}</small>}
          {loadErr && <small className="mcp-err" data-testid="mcp-list-error" role="alert">{loadErr}</small>}
          {groups.map(([key, title, list]) => list.length > 0 && (
            <div key={key} className="mcp-group" data-testid={`mcp-group-${key}`}>
              <small>{title}</small>
              {list.map(row)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
