import type { AgentRef, LifecycleBand, StageCode, StagePhase } from '@af/shared';
import type { BeltTone } from './belt.ts';

/** A machine on a line: an AI-DLC stage, or the single "Session" machine. */
export type MachineId = StageCode | 'session';
export interface Focus { projectId?: string; zoneKey?: string; sliceId?: string; stage?: MachineId }
export type Tier = 1 | 2 | 3 | 4;

export type Selection =
  | { kind: 'agent'; sessionId: string; ref: AgentRef }
  | { kind: 'gate'; interactionId: string }
  | { kind: 'unit'; sessionId: string; id: string };

export interface Rect { x: number; y: number; w: number; h: number } // x,y = top-left

/**
 * Colour role: yellow = needs you (a ❓ question / permission), violet = waits for your approval to go on (👋, a turn
 * that handed control back), green = done, blue = running, grey = not started / idle, red = error.
 */
export type Tone = 'ask' | 'wait' | 'done' | 'run' | 'idle' | 'error';
export type NodeKind = 'hub' | 'zone' | 'box' | 'line' | 'machine' | 'agent' | 'unit' | 'tray' | 'dock';
export type UnitShape = 'circle' | 'square' | 'diamond' | 'triangle' | 'hex' | 'star' | 'rocket';

export interface SceneNode {
  id: string;                 // `${kind}:${key}` — stable across rebuilds
  kind: NodeKind;
  key: string;                // projectId / sliceId / MachineId / `${sessionId}-${ref}` / unit id / 'hub' / 'unknown' / 'release'
  x: number; y: number;       // centre, world coordinates
  w: number; h: number;
  label: string;
  sublabel: string;
  tone: Tone;
  phase: StagePhase | null;   // machines: phase colour
  shape: UnitShape | null;    // units
  badge: number;              // pending ❓ inside this node
  ask: string | null;         // oldest pending interaction id inside this node
  target: Focus | null;       // drill-down focus when the body is clicked
  select: Selection | null;   // panel selection when the body is clicked
  parentId: string | null;    // connector to another node (agent → parent agent / machine)
  running: boolean;           // animates belts / gears
  fill?: string;              // unit: fill colour (line: idea-root colour); stroke then follows tone
  strip: { code: string; tone: Tone; label?: string }[] | null; // line: stage cells (code + optional human name)
  icon: string | null;       // hub: icon key for DrawOpts.icon
  tag?: string;               // unit: short text drawn inside the shape (workflow "T3")
  fixes?: number;             // unit: red badge with the number of fix rounds (workflow)
  wait?: string;              // line: the session waits for your approval here — 👋 badge (the asking sentence; click opens the chat)
  progress?: number;          // workflow assembler: done/total of the plan being assembled (0..1)
  docked?: boolean;           // workflow rocket waiting in Ready to launch: drawn on a launch pad
  moving?: boolean;           // set while a tween carries the unit along the belt (draw glows it)
}

/** Workflow: Orchestration's dashed "baton" to the machine at work (violet when it waits for your approval there). */
export interface Baton { from: [number, number]; to: [number, number]; tone: 'run' | 'wait' }

export interface Belt { points: [number, number][]; tone: BeltTone; width: number; fade?: 'end' }

export type LineBand = 'ln-idea' | 'ln-plan' | 'ln-build' | 'ln-check' | 'ln-ship';

export interface PhaseBand { phase: StagePhase | LifecycleBand | LineBand; label: string; x0: number; x1: number; y0: number; y1: number; active?: boolean }

export interface Scene {
  tier: Tier;
  focus: Focus;               // the focus this scene was built for
  nodes: SceneNode[];         // draw order = hit priority (later wins)
  belts: Belt[];
  bands: PhaseBand[];
  bounds: Rect;
  empty: string | null;       // DOM message when there is nothing to show
  assign: { projectId: string; sliceId: string } | null; // "Giao việc cho slice này"
  animated: boolean;          // some visible node is running ⇒ keep the rAF loop alive
  batons?: Baton[];
}

