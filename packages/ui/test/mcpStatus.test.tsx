// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { McpStatus } from '../src/components/McpStatus.tsx';

afterEach(cleanup);

describe('McpStatus', () => {
  it('renders nothing without servers', () => {
    const { container } = render(<McpStatus servers={[]} />);
    expect(container).toBeEmptyDOMElement();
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
});
