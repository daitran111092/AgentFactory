import { timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export function checkBridgeSecret(provided: string | undefined, expected: string): boolean {
  if (provided === undefined) return false;
  const a = Buffer.from(provided), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** CF Access JWT verifier. In local/test mode (no team domain) it only accepts RELAY_TEST_TOKEN. */
export function makeAccessVerifier(cfg: { accessTeamDomain: string | null; accessAud: string | null }): (jwt: string | undefined) => Promise<boolean> {
  const { accessTeamDomain: domain, accessAud: aud } = cfg;
  if (!domain || !aud) {
    return async (jwt) => {
      const test = process.env.RELAY_TEST_TOKEN;
      return !!test && jwt === test;
    };
  }
  const JWKS = createRemoteJWKSet(new URL(`https://${domain}/cdn-cgi/access/certs`));
  return async (jwt) => {
    if (!jwt) return false;
    try {
      await jwtVerify(jwt, JWKS, { issuer: `https://${domain}`, audience: aud });
      return true;
    } catch { return false; }
  };
}
