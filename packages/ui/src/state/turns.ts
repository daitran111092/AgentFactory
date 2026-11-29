import type { ChatNode } from './reduce.ts';

export interface Turn {
  id: string;
  userNode: ChatNode | null;
  followUps: ChatNode[];
}

/** Group a flat list of root-level ChatNodes into conversation turns.
 *  Each `kind: 'user'` node starts a new turn.
 *  Nodes that appear before the first user message go into a "pre-turn" with `userNode: null`.
 *  A divider (`/clear`) is a block of its own and ends the current turn.
 */
export function groupIntoTurns(nodes: ChatNode[]): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | null = null;

  for (const node of nodes) {
    if (node.item.kind === 'divider') {
      // Its own block, never folded into a collapsed turn: what follows starts afresh.
      turns.push({ id: `divider-${node.item.seq}`, userNode: null, followUps: [node] });
      current = null;
    } else if (node.item.kind === 'user') {
      // Start a new turn
      current = { id: `turn-${node.item.seq}`, userNode: node, followUps: [] };
      turns.push(current);
    } else {
      if (current === null) {
        // Pre-turn: nodes before the first user message
        current = { id: turns.length ? `turn-pre-${node.item.seq}` : 'turn-pre', userNode: null, followUps: [] };
        turns.push(current);
      }
      current.followUps.push(node);
    }
  }

  return turns;
}
