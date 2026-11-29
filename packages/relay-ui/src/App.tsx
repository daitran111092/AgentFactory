import { useEffect, useRef, useState } from 'react';
import { createStore } from './store.ts';
import { connectRelay } from './api.ts';
import { loadList, saveList } from './cache.ts';
import { SessionList } from './components/SessionList.tsx';
import { Banner } from './components/Banner.tsx';
import { TopBar } from './components/TopBar.tsx';
import { SessionView } from './components/SessionView.tsx';

const TOKEN_KEY = 'relay-token';
export function App() {
  const store = useRef(createStore()).current;
  const [, force] = useState(0);
  const [connected, setConnected] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [api, setApi] = useState<ReturnType<typeof connectRelay> | null>(null);
  useEffect(() => {
    const off = store.subscribe(() => force((n) => n + 1));
    return () => { off(); };
  }, [store]);
  useEffect(() => {
    const token = new URLSearchParams(location.search).get('token') ?? localStorage.getItem(TOKEN_KEY) ?? '';
    if (token) localStorage.setItem(TOKEN_KEY, token);
    loadList().then((l) => { if (l) store.applyCached(l); }).catch(() => { /* no cache yet */ });
    const conn = connectRelay(token, (m) => {
      store.applyServer(m);
      if (m.t === 'snapshot' && store.getState().synced) { const st = store.getState(); saveList({ sessions: st.sessions, interactions: st.interactions, projects: st.projects, groups: st.groups }).catch(() => { /* best-effort */ }); }
    }, setConnected);
    setApi(conn);
    return () => { conn.close(); setApi(null); };
  }, [store]);
  const st = store.getState();
  return (
    <div className="app">
      <TopBar bridgeOnline={st.bridgeOnline} connected={connected} />
      <Banner bridgeOnline={st.bridgeOnline} connected={connected} />
      {open
        ? <SessionView store={store} api={api} sessionId={open} onBack={() => setOpen(null)} />
        : <div className="list-scroll"><SessionList sessions={st.sessions} interactions={st.interactions} projects={st.projects} groups={st.groups} synced={st.synced} onOpen={setOpen} /></div>}
    </div>
  );
}
