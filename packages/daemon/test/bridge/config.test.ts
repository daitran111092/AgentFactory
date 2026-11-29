import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRelayConfig } from '../../src/bridge/config.ts';
import { tmpDir } from '../helpers.ts';

describe('readRelayConfig', () => {
  it('returns null when the file is absent', () => {
    expect(readRelayConfig(tmpDir())).toBeNull();
  });
  it('reads a valid relay.json', () => {
    const d = tmpDir();
    writeFileSync(join(d, 'relay.json'), JSON.stringify({ relayUrl: 'wss://bridge.example.com/bridge', bridgeSecret: 's', cfAccessClientId: 'id', cfAccessClientSecret: 'sec' }));
    expect(readRelayConfig(d)).toEqual({ relayUrl: 'wss://bridge.example.com/bridge', bridgeSecret: 's', cfAccessClientId: 'id', cfAccessClientSecret: 'sec' });
  });
  it('returns null when required fields are missing or JSON malformed', () => {
    const d = tmpDir();
    writeFileSync(join(d, 'relay.json'), JSON.stringify({ relayUrl: 'wss://x' }));
    expect(readRelayConfig(d)).toBeNull();
    const d2 = tmpDir();
    writeFileSync(join(d2, 'relay.json'), '{ not json');
    expect(readRelayConfig(d2)).toBeNull();
  });
});
