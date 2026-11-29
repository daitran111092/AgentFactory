import type { McpServerStatus } from '@af/shared';

type Level = 'ok' | 'warn' | 'bad';
const LEVEL: Record<string, Level> = { connected: 'ok', failed: 'bad' };
const LABEL: Record<string, string> = { connected: 'đã kết nối', failed: 'không kết nối được', 'needs-auth': 'cần đăng nhập', pending: 'đang kết nối' };

/** Topbar chips for the open session's MCP servers. Laid out right-to-left: the first server sits next to
 *  the connection pill and the row grows leftwards (clipped on the left when it runs out of room). */
export function McpStatus({ servers }: { servers: McpServerStatus[] }) {
  if (!servers.length) return null;
  const ok = servers.filter((m) => m.status === 'connected').length;
  return (
    <div className="mcp-status" data-testid="mcp-status" role="group" aria-label={`MCP: ${ok}/${servers.length} đã kết nối`}>
      {servers.map((m) => (
        <span key={m.name} className="mcp-chip" data-testid="mcp-chip" data-level={LEVEL[m.status] ?? 'warn'}
          title={`MCP ${m.name}: ${LABEL[m.status] ?? m.status}`}>
          <i className="mcp-dot" aria-hidden="true" />{m.name}
        </span>
      ))}
    </div>
  );
}
