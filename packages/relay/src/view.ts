import type { AppEvent, BridgeSync, CompanionState, Interaction, RelayProject, SessionDTO, SessionGroupDTO } from '@af/shared';

export const MESSAGE_BUFFER = 50;

export class RelayView {
  private sessions = new Map<string, SessionDTO>();
  private interactions = new Map<string, Interaction>();
  private msgs = new Map<string, AppEvent[]>();
  private _lastSeq = 0;
  private projects: RelayProject[] = [];
  private groups: SessionGroupDTO[] = [];
  private synced = false;
  /** The daemon's companion state (Ignition Mobile); null until a bridge sends one. */
  companion: CompanionState | null = null;

  get lastSeq(): number { return this._lastSeq; }
  get isSynced(): boolean { return this.synced; }

  setCompanion(state: CompanionState): void { this.companion = state; }

  /** Apply one redacted event. Returns false (no-op) if seq <= lastSeq. */
  apply(ev: AppEvent): boolean {
    if (ev.seq <= this._lastSeq) return false;
    this._lastSeq = ev.seq;
    switch (ev.t) {
      case 'session.created':
      case 'session.updated': this.sessions.set(ev.session.id, ev.session); break;
      case 'session.removed': this.sessions.delete(ev.sessionId); break;
      case 'message.user':
      case 'message.assistant': this.push(ev.sessionId, ev); break;
      case 'interaction.raised': this.interactions.set(ev.interaction.id, ev.interaction); break;
      case 'interaction.resolved': this.interactions.delete(ev.interaction.id); break;
      case 'groups.updated': this.groups = [...this.groups.filter((g) => g.projectId !== ev.projectId), ...ev.groups]; break;
      // session.reviewed / turn.finished: no view mutation, just advances lastSeq & relays live.
    }
    return true;
  }

  private push(sessionId: string, ev: AppEvent): void {
    const arr = this.msgs.get(sessionId) ?? [];
    arr.push(ev);
    if (arr.length > MESSAGE_BUFFER) arr.splice(0, arr.length - MESSAGE_BUFFER);
    this.msgs.set(sessionId, arr);
  }

  /** The bridge's full state on connect: replaces sessions, interactions, projects and groups (messages and lastSeq kept). */
  replaceAll(sync: BridgeSync): void {
    this.sessions = new Map(sync.sessions.map((x) => [x.id, x]));
    this.interactions = new Map(sync.interactions.map((x) => [x.id, x]));
    this.projects = sync.projects;
    this.groups = sync.groups;
    this.companion = sync.companion ?? null;
    this.synced = true;
  }

  messages(sessionId: string): AppEvent[] { return [...(this.msgs.get(sessionId) ?? [])]; }

  snapshot(): { sessions: SessionDTO[]; interactions: Interaction[]; lastSeq: number; projects: RelayProject[]; groups: SessionGroupDTO[]; synced: boolean } {
    return { sessions: [...this.sessions.values()], interactions: [...this.interactions.values()], lastSeq: this._lastSeq, projects: this.projects, groups: this.groups, synced: this.synced };
  }
}
