// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { McpStatus } from '../src/components/McpStatus.tsx';
import { Api } from '../src/api.ts';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('McpStatus', () => {
  it('renders only the gear without servers', () => {
    render(<McpStatus servers={[]} />);
    expect(screen.queryByTestId('mcp-status')).toBeNull();
    expect(screen.getByTestId('mcp-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-toggle').querySelector('svg')?.getAttribute('data-icon')).toBe('folder-plugins');
  });

  it('renders one chip per server in declared order, coloured by status, with a tooltip', () => {
    render(<McpStatus servers={[
      { name: 'jira', status: 'connected' }, { name: 'docs', status: 'failed' },
      { name: 'figma', status: 'needs-auth' }, { name: 'slow', status: 'pending' }, { name: 'odd', status: 'weird' },
    ]} />);
    const chips = screen.getAllByTestId('mcp-chip');
    expect(chips.map((c) => c.textContent)).toEqual(['jira', 'docs', 'figma', 'slow', 'odd']);
    expect(chips.map((c) => c.dataset.level)).toEqual(['ok', 'bad', 'warn', 'warn', 'warn']);
    expect(chips[1]).toHaveAttribute('title', 'MCP docs: không kết nối được');
    expect(chips[2]).toHaveAttribute('title', 'MCP figma: cần đăng nhập');
    expect(screen.getByTestId('mcp-status')).toHaveAttribute('aria-label', 'MCP: 1/5 đã kết nối');
  });

  describe('server list', () => {
    type Logins = Record<string, { state: 'running' | 'ok' | 'failed'; error?: string }>;
    const rows = [
      { name: 'a', scope: 'project' as const, action: 'reconnect' as const },
      { name: 'l', scope: 'local' as const, action: 'reconnect' as const },
      { name: 'g', scope: 'user' as const, action: 'login' as const, url: 'https://g/mcp', state: null },
    ];
    const open = async (servers: { name: string; status: string }[] = [], logins?: Logins) => {
      render(<McpStatus servers={servers} sessionId="s1" logins={logins} />);
      fireEvent.click(screen.getByTestId('mcp-toggle'));
      return screen.findAllByTestId('mcp-row');
    };
    const row = (name: string) => screen.getAllByTestId('mcp-row').find((r) => r.dataset.name === name)!;

    it('groups Dự án (project + local) then Global, green only when connected', async () => {
      vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      await open([{ name: 'a', status: 'connected' }, { name: 'l', status: 'failed' }]);
      expect(screen.getByTestId('mcp-group-project')).toHaveTextContent('Dự án');
      expect(screen.getByTestId('mcp-group-user')).toHaveTextContent('Global');
      expect([...screen.getByTestId('mcp-group-project').querySelectorAll('[data-testid="mcp-row"]')].map((r) => r.textContent)).toEqual(['a', 'l']);
      expect(row('a').dataset.level).toBe('ok');
      expect(row('l').dataset.level).toBe('bad');
      expect(row('g').dataset.level).toBe('bad'); // no live status → red
    });

    it('pending is amber', async () => {
      vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      await open([{ name: 'a', status: 'pending' }]);
      expect(row('a').dataset.level).toBe('warn');
    });

    it('hides an empty group', async () => {
      vi.spyOn(Api, 'mcpServers').mockResolvedValue([rows[0]]);
      await open();
      expect(screen.queryByTestId('mcp-group-user')).toBeNull();
    });

    it('a green row has no action; a red login row offers Đăng nhập', async () => {
      vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      const login = vi.spyOn(Api, 'mcpLogin').mockResolvedValue({ state: 'running' });
      await open([{ name: 'a', status: 'connected' }]);
      fireEvent.click(row('a'));
      expect(screen.queryByTestId('mcp-action')).toBeNull();
      fireEvent.click(row('g'));
      const btn = screen.getAllByTestId('mcp-action')[0];
      expect(btn).toHaveTextContent('Đăng nhập');
      fireEvent.click(btn);
      expect(login).toHaveBeenCalledWith('s1', 'g');
    });

    it('a red login row also offers Kết nối lại (server down after login)', async () => {
      vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      const rc = vi.spyOn(Api, 'mcpReconnect').mockResolvedValue({ suspended: [] });
      await open([{ name: 'g', status: 'failed' }]);
      fireEvent.click(row('g'));
      expect(screen.getAllByTestId('mcp-action').map((b) => b.textContent)).toEqual(['Đăng nhập', 'Kết nối lại']);
      fireEvent.click(screen.getAllByTestId('mcp-action')[1]);
      expect(rc).toHaveBeenCalledWith('s1', 'g');
    });

    it('a red reconnect row offers Kết nối lại', async () => {
      vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      const rc = vi.spyOn(Api, 'mcpReconnect').mockResolvedValue({ suspended: [] });
      await open();
      fireEvent.click(row('l'));
      fireEvent.click(screen.getByTestId('mcp-action'));
      expect(screen.getByTestId('mcp-action')).toHaveTextContent('Kết nối lại');
      expect(rc).toHaveBeenCalledWith('s1', 'l');
    });

    it('a running login disables the button and says so; a failure shows its error', async () => {
      vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      await open([], { 'https://g/mcp': { state: 'running' } });
      fireEvent.click(row('g'));
      expect(row('g')).toHaveTextContent('đang đăng nhập…');
      expect(screen.getAllByTestId('mcp-action')[0]).toBeDisabled();
      cleanup();
      vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      await open([], { 'https://g/mcp': { state: 'failed', error: 'hết thời gian' } });
      expect(row('g')).toHaveTextContent('hết thời gian');
    });

    it('shows a per-row error when the action fails', async () => {
      vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      vi.spyOn(Api, 'mcpLogin').mockRejectedValue(new Error('503'));
      await open();
      fireEvent.click(row('g'));
      fireEvent.click(screen.getAllByTestId('mcp-action')[0]);
      expect(await screen.findByTestId('mcp-row-error')).toHaveTextContent('503');
    });

    it('shows an error when the list fails to load', async () => {
      vi.spyOn(Api, 'mcpServers').mockRejectedValue(new Error('boom'));
      render(<McpStatus servers={[]} sessionId="s1" />);
      fireEvent.click(screen.getByTestId('mcp-toggle'));
      expect(await screen.findByTestId('mcp-list-error')).toHaveTextContent('boom');
    });

    it('refetches when the session changes', async () => {
      const list = vi.spyOn(Api, 'mcpServers').mockResolvedValueOnce(rows).mockResolvedValueOnce([{ name: 'other', scope: 'project', action: 'reconnect' }]);
      const { rerender } = render(<McpStatus servers={[]} sessionId="s1" />);
      fireEvent.click(screen.getByTestId('mcp-toggle'));
      await screen.findAllByTestId('mcp-row');
      rerender(<McpStatus servers={[]} sessionId="s2" />);
      await screen.findByText('other');
      expect(screen.getAllByTestId('mcp-row')).toHaveLength(1);
      expect(list).toHaveBeenCalledTimes(2);
    });

    it('an empty list says Chưa define MCP (only once loaded)', async () => {
      let done!: (v: never[]) => void;
      vi.spyOn(Api, 'mcpServers').mockReturnValue(new Promise((r) => { done = r; }));
      render(<McpStatus servers={[]} sessionId="s1" />);
      fireEvent.click(screen.getByTestId('mcp-toggle'));
      expect(screen.queryByText('Chưa define MCP')).toBeNull();
      done([]);
      expect(await screen.findByText('Chưa define MCP')).toBeInTheDocument();
    });

    it('no sessionId: says so, no fetch', () => {
      const f = vi.spyOn(Api, 'mcpServers').mockResolvedValue(rows);
      render(<McpStatus servers={[]} />);
      fireEvent.click(screen.getByTestId('mcp-toggle'));
      expect(f).not.toHaveBeenCalled();
      expect(screen.getByTestId('mcp-pop')).toHaveTextContent('Chưa mở session');
    });
  });
});
