import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RelayClientConfig {
  relayUrl: string;
  bridgeSecret: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

/** Read <dataDir>/relay.json. Absent/malformed/incomplete → null (bridge stays off). */
export function readRelayConfig(dataDir: string): RelayClientConfig | null {
  let raw: string;
  try { raw = readFileSync(join(dataDir, 'relay.json'), 'utf8'); } catch { return null; }
  let o: any; try { o = JSON.parse(raw); } catch { return null; }
  if (typeof o?.relayUrl !== 'string' || typeof o?.bridgeSecret !== 'string') return null;
  return {
    relayUrl: o.relayUrl,
    bridgeSecret: o.bridgeSecret,
    ...(typeof o.cfAccessClientId === 'string' ? { cfAccessClientId: o.cfAccessClientId } : {}),
    ...(typeof o.cfAccessClientSecret === 'string' ? { cfAccessClientSecret: o.cfAccessClientSecret } : {}),
  };
}
