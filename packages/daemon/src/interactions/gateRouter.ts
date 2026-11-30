import type { Interaction, InteractionPayload, UserInput } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { SessionManager } from '../sessions/manager.ts';
import { titleFrom } from '../sessions/manager.ts';

export interface GateRouterDeps { repo: Repo; sessions: SessionManager }

/**
 * Routes an answered gate interaction's answer to the session responsible for its slice
 * (SP1 spec §5.2 step 3): send `{choice}` or `{choice}: {note}` to the slice's most
 * recently updated non-error session, or start a new one for the slice if none exists.
 *
 * No-op (returns null) for anything that is not an answered `gate` interaction tied to a
 * slice — permission/question answers, and gates with no sliceId, are left untouched.
 */
export async function routeGateAnswer(deps: GateRouterDeps, interaction: Interaction): Promise<string | null> {
  if (interaction.kind !== 'gate' || !interaction.sliceId) return null;
  const answer = interaction.answer;
  if (!answer || answer.kind !== 'gate') return null;
  const payload = interaction.payload as Extract<InteractionPayload, { kind: 'gate' }>;

  const note = answer.note?.trim();
  const choiceLine = note ? `${answer.choice}: ${note}` : answer.choice;
  const input: UserInput = { text: `[AI-DLC gate] ${payload.text}\n${choiceLine}` };

  const sliceId = interaction.sliceId;
  // repo.listSessions() is ordered most-recently-updated first (see Repo.listSessions).
  const target = deps.repo.listSessions().find((s) => s.sliceId === sliceId && s.state !== 'error');
  if (target) {
    await deps.sessions.send(target.id, input);
    return target.id;
  }

  const created = deps.sessions.create({
    projectId: interaction.projectId,
    sliceId,
    prompt: input,
    title: titleFrom(payload.text),
    vendor: 'claude', // the gate flow relies on the factory MCP, which Codex/OpenCode sessions do not have
  });
  return created.id;
}
