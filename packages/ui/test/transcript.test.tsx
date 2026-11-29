// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { groupIntoTurns } from '../src/state/turns.ts';
import { groupItems, itemsFromBodies } from '../src/state/reduce.ts';
import { Transcript } from '../src/components/Transcript.tsx';
import { useState } from 'react';

// ── helpers ───────────────────────────────────────────────────────────────────

function makeNodes() {
  const items = itemsFromBodies([
    { t: 'message.user', sessionId: 's', text: 'Câu hỏi 1', imageCount: 0 },
    { t: 'message.assistant', sessionId: 's', agentRef: 'main', text: 'Trả lời 1' },
    { t: 'tool.called', sessionId: 's', agentRef: 'main', toolUseId: 't1', name: 'Bash', input: { command: 'ls' } },
    { t: 'turn.finished', sessionId: 's', usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.01, durationMs: 1000, isError: false },
    { t: 'message.user', sessionId: 's', text: 'Câu hỏi 2', imageCount: 0 },
    { t: 'message.assistant', sessionId: 's', agentRef: 'main', text: 'Trả lời 2' },
  ]);
  return groupItems(items);
}

// Controlled wrapper so we can test toggle behaviour
function ControlledTranscript({ nodes }: { nodes: ReturnType<typeof groupItems> }) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  return <Transcript nodes={nodes} expandedIds={expandedIds} setExpandedIds={setExpandedIds} />;
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe('groupIntoTurns', () => {
  it('groups a typical stream into turns correctly', () => {
    const nodes = makeNodes();
    const turns = groupIntoTurns(nodes);

    // Two user messages → two turns, no pre-turn
    expect(turns).toHaveLength(2);

    // First turn
    expect(turns[0].userNode?.item).toMatchObject({ kind: 'user', text: 'Câu hỏi 1' });
    // followUps: assistant + tool-called + turn-finished (tool.result not in items because no result event)
    expect(turns[0].followUps.length).toBeGreaterThanOrEqual(2);

    // Second turn
    expect(turns[1].userNode?.item).toMatchObject({ kind: 'user', text: 'Câu hỏi 2' });
    expect(turns[1].followUps.length).toBeGreaterThanOrEqual(1);
  });

  it('puts nodes before first user into a pre-turn with userNode=null', () => {
    const items = itemsFromBodies([
      { t: 'message.assistant', sessionId: 's', agentRef: 'main', text: 'Hệ thống khởi động' },
      { t: 'message.user', sessionId: 's', text: 'Xin chào', imageCount: 0 },
    ]);
    const nodes = groupItems(items);
    const turns = groupIntoTurns(nodes);

    expect(turns).toHaveLength(2);
    expect(turns[0].id).toBe('turn-pre');
    expect(turns[0].userNode).toBeNull();
    expect(turns[0].followUps).toHaveLength(1);
    expect(turns[1].userNode?.item).toMatchObject({ kind: 'user', text: 'Xin chào' });
  });
});

describe('TurnBlock', () => {
  it('renders collapsed with a summary line when not expanded', () => {
    const nodes = makeNodes();
    render(<ControlledTranscript nodes={nodes} />);

    // Each turn block should be present
    const blocks = screen.getAllByTestId('turn-block');
    expect(blocks.length).toBeGreaterThanOrEqual(1);

    // At least one summary should be visible (collapsed state)
    const summaries = screen.queryAllByTestId('turn-summary');
    expect(summaries.length).toBeGreaterThanOrEqual(1);
    // Summary should contain Vietnamese message count text
    expect(summaries[0].textContent).toMatch(/tin nhắn|tool call/);
  });

  it('clicking the turn header expands the turn and hides the summary', () => {
    const nodes = makeNodes();
    render(<ControlledTranscript nodes={nodes} />);

    const blocks = screen.getAllByTestId('turn-block');
    const firstBlock = blocks[0];

    // Initially collapsed — summary present
    const summaryBefore = firstBlock.querySelector('[data-testid="turn-summary"]');
    expect(summaryBefore).toBeInTheDocument();

    // Click the header to expand
    const header = firstBlock.querySelector('.turn-header') as HTMLElement;
    fireEvent.click(header);

    // After expansion, summary should be gone
    const summaryAfter = firstBlock.querySelector('[data-testid="turn-summary"]');
    expect(summaryAfter).toBeNull();

    // Block should have the expanded class
    expect(firstBlock.classList).toContain('expanded');
  });
});

describe('account-switch notice', () => {
  it('renders an account-switch notice as a system line', () => {
    const nodes = [{ item: { kind: 'notice' as const, seq: 1, text: 'Đã chuyển sang B vì A hết limit 5h' }, children: [] }];
    render(<ControlledTranscript nodes={nodes} />);
    expect(screen.getByText('Đã chuyển sang B vì A hết limit 5h')).toHaveClass('notice');
  });
});
