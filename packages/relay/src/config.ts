export interface RelayConfig {
  port: number;
  bridgeSecret: string;
  accessTeamDomain: string | null;
  accessAud: string | null;
  uiDir: string | null;
  fcmServiceAccount: object | null;
}

export function loadRelayConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const bridgeSecret = env.RELAY_BRIDGE_SECRET ?? '';
  if (!bridgeSecret) throw new Error('RELAY_BRIDGE_SECRET is required');
  const port = Number(env.RELAY_PORT ?? 8080);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`Invalid RELAY_PORT: ${env.RELAY_PORT}`);
  let fcmServiceAccount: object | null = null;
  if (env.FCM_SERVICE_ACCOUNT_JSON) {
    try { fcmServiceAccount = JSON.parse(env.FCM_SERVICE_ACCOUNT_JSON); }
    catch { throw new Error('Invalid FCM_SERVICE_ACCOUNT_JSON (not valid JSON)'); }
  }
  return {
    port,
    bridgeSecret,
    accessTeamDomain: env.CF_ACCESS_TEAM_DOMAIN ?? null,
    accessAud: env.CF_ACCESS_AUD ?? null,
    uiDir: env.RELAY_UI_DIR ?? null,
    fcmServiceAccount,
  };
}
