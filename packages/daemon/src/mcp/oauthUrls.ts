const KEY = 'mcp_oauth_urls';

/** Remote MCP urls the user logged in to via mcp-remote; such header-less http/sse entries then start through mcp-remote (buildMcpServers). */
export class McpOAuthUrls {
  constructor(private repo: { getSetting(k: string): string | null | undefined; setSetting(k: string, v: string): void }) {}

  list(): string[] {
    try {
      const v: unknown = JSON.parse(this.repo.getSetting(KEY) ?? '[]');
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch { return []; }
  }

  add(url: string): void {
    const cur = this.list();
    if (!cur.includes(url)) this.repo.setSetting(KEY, JSON.stringify([...cur, url]));
  }
}
