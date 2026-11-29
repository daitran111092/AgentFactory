import type { Slice, Unit, GateSignal, OperatingModel } from '@af/shared';

export interface ProjectMeta { hubIdHint: string | null; operatingModel: OperatingModel | null }

export interface AdapterParseResult {
  slices: Slice[];
  units: Unit[];
  gates: GateSignal[];
  /** v1 only: identity read from project.md. */
  meta?: ProjectMeta;
}

export interface AidlcAdapter {
  readonly version: 'v0.8' | 'v1';
  detect(root: string): Promise<boolean>;
  parseProject(root: string, projectId: string): Promise<AdapterParseResult>;
  watchPaths(root: string): string[];
}

export class NotImplementedError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'NotImplementedError';
  }
}
