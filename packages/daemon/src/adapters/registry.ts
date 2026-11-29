import { v08Adapter } from './v08.ts';
import { v1Adapter } from './v1.ts';
import type { AidlcAdapter } from './types.ts';

export { NotImplementedError } from './types.ts';
export type { AidlcAdapter, AdapterParseResult } from './types.ts';

export async function detectVersion(root: string): Promise<'v0.8' | 'v1' | 'none'> {
  if (await v1Adapter.detect(root)) return 'v1';
  if (await v08Adapter.detect(root)) return 'v0.8';
  return 'none';
}

export function resolveAdapter(version: 'v0.8' | 'v1'): AidlcAdapter {
  return version === 'v1' ? v1Adapter : v08Adapter;
}
