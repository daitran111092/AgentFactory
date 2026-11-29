export function Banner({ bridgeOnline, connected = true }: { bridgeOnline: boolean; connected?: boolean }) {
  if (!connected) return <div className="banner-offline cut">Mất kết nối relay, đang kết nối lại…</div>;
  if (bridgeOnline) return null;
  return <div className="banner-offline cut">Mac offline: đang hiện dữ liệu cũ, lệnh gửi sẽ bị từ chối.</div>;
}
