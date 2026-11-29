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
    expect(c).toEqual({ port: 9000, bridgeSecret: 'x', accessTeamDomain: 'myteam.cloudflareaccess.com', accessAud: 'aud123', uiDir: '/ui', fcmServiceAccount: null });
  });
  it('throws when bridge secret missing', () => {
    expect(() => loadRelayConfig({})).toThrow(/RELAY_BRIDGE_SECRET/);
  });
});
