import type { Vendor } from '@af/shared';
import type { AccountPort } from '../src/accounts/service.ts';

/** Minimal AccountPort for vendor-resolution tests: Claude account 'acc-2' / 'A', Codex account 'X';
 *  `defaultVendor` as given; everything usable. */
export function stubAccounts(defaultVendor: Vendor): AccountPort & { def: Vendor } {
  const vendors: Record<string, Vendor> = { A: 'claude', 'acc-2': 'claude', X: 'codex' };
  const port = {
    def: defaultVendor,
    active: (v: Vendor = 'claude') => ({ id: v === 'codex' ? 'X' : 'A', configDir: null }),
    autoSwitch: () => true, label: (id: string) => id, count: () => 3, recordUsage: () => {}, markLimited: () => '',
    pickTarget: () => null, setActive: () => {}, earliestReset: () => null, vendorOf: (id: string) => vendors[id] ?? null,
    hasUsable: () => true, configDirOf: () => null, usability: (id: string) => (id in vendors ? 'ok' as const : null),
    markExpired: () => false, clearExpired: () => false,
    defaultVendor: () => port.def, setDefaultVendor: (v: Vendor) => { port.def = v; },
  };
  return port;
}
