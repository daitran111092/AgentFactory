import { describe, it, expect } from 'vitest';
import { loadRelayConfig } from '../src/config.ts';

describe('loadRelayConfig', () => {
  it('defaults port 8080, empty access = null, requires bridge secret', () => {
    const c = loadRelayConfig({ RELAY_BRIDGE_SECRET: 's' });
    expect(c.port).toBe(8080);
    expect(c.bridgeSecret).toBe('s');
    expect(c.accessTeamDomain).toBeNull();
    expect(c.accessAud).toBeNull();
  });
  it('reads overrides', () => {
    const c = loadRelayConfig({ RELAY_PORT: '9000', RELAY_BRIDGE_SECRET: 'x', CF_ACCESS_TEAM_DOMAIN: 'myteam.cloudflareaccess.com', CF_ACCESS_AUD: 'aud123', RELAY_UI_DIR: '/ui' });
    expect(c).toEqual({ port: 9000, bridgeSecret: 'x', accessTeamDomain: 'myteam.cloudflareaccess.com', accessAud: 'aud123', uiDir: '/ui', fcmServiceAccount: null, twa: null });
  });
  it('reads the TWA app: package + comma-separated fingerprints, null unless both are set', () => {
    expect(loadRelayConfig({ RELAY_BRIDGE_SECRET: 'x', RELAY_TWA_PACKAGE: 'com.example.app', RELAY_TWA_SHA256: 'AA:BB, CC:DD' }).twa)
      .toEqual({ packageName: 'com.example.app', sha256: ['AA:BB', 'CC:DD'] });
    expect(loadRelayConfig({ RELAY_BRIDGE_SECRET: 'x', RELAY_TWA_PACKAGE: 'com.example.app' }).twa).toBeNull();
  });
  it('throws when bridge secret missing', () => {
    expect(() => loadRelayConfig({})).toThrow(/RELAY_BRIDGE_SECRET/);
  });
});
