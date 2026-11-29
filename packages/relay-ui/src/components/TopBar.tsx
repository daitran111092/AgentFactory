export function TopBar({ bridgeOnline, connected }: { bridgeOnline: boolean; connected: boolean }) {
  const [cls, label] = !connected ? ['lost', 'Link lost'] : bridgeOnline ? ['on', 'Mac online'] : ['off', 'Mac offline'];
  return (
    <header className="topbar">
      <span className="brand">Agent <b>Factory</b></span>
      <span className="spacer" />
      <span className={`pill cut ${cls}`} role="status"><span className="dot" />{label}</span>
    </header>
  );
}
