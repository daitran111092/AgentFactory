export interface RelayConfig {
  port: number;
  bridgeSecret: string;
  accessTeamDomain: string | null;
  accessAud: string | null;
  uiDir: string | null;
  fcmServiceAccount: object | null;
  /** Android app allowed to open the UI as a Trusted Web Activity (RELAY_TWA_PACKAGE + RELAY_TWA_SHA256); null = none. */
  twa: { packageName: string; sha256: string[] } | null;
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
  const twaPackage = env.RELAY_TWA_PACKAGE ?? '';
  const twaSha = (env.RELAY_TWA_SHA256 ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return {
    port,
    bridgeSecret,
    accessTeamDomain: env.CF_ACCESS_TEAM_DOMAIN ?? null,
    accessAud: env.CF_ACCESS_AUD ?? null,
    uiDir: env.RELAY_UI_DIR ?? null,
    fcmServiceAccount,
    twa: twaPackage && twaSha.length ? { packageName: twaPackage, sha256: twaSha } : null,
  };
}
