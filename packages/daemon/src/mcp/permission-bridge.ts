// Launched by `claude` via --mcp-config. Relays permission prompts to the Agent Factory daemon.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { fetch, Agent } from 'undici';
import { z } from 'zod';

const url = process.env.FACTORY_URL ?? '';
const token = process.env.FACTORY_TOKEN ?? '';
const sessionId = process.env.FACTORY_SESSION ?? '';
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 }); // the user may take hours to answer

const deny = (message: string) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ behavior: 'deny', message }) }] });

const server = new McpServer({ name: 'factory', version: '0.1.0' });
server.tool(
  'permission',
  'Routes Claude Code permission prompts and questions to the Agent Factory app.',
  { tool_name: z.string(), input: z.record(z.string(), z.unknown()), tool_use_id: z.string().optional() },
  async ({ tool_name, input, tool_use_id }, extra) => {
    try {
      const res = await fetch(`${url}/internal/permission`, {
        method: 'POST', dispatcher, signal: extra.signal, // an MCP cancellation aborts the held request
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId, toolName: tool_name, input, toolUseId: tool_use_id ?? null }),
      });
      if (!res.ok) return deny(`Agent Factory returned HTTP ${res.status}.`);
      return { content: [{ type: 'text' as const, text: await res.text() }] };
    } catch (err) {
      return deny(`Agent Factory is unreachable: ${(err as Error).message}`);
    }
  },
);
await server.connect(new StdioServerTransport());
