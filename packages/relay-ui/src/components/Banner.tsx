import { t } from '@af/shared';
export function Banner({ bridgeOnline, connected = true }: { bridgeOnline: boolean; connected?: boolean }) {
  if (!connected) return <div className="banner-offline cut">{t('relay.offlineRelay')}</div>;
  if (bridgeOnline) return null;
  return <div className="banner-offline cut">{t('relay.macOffline')}</div>;
}
