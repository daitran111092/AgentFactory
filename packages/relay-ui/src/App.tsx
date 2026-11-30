import { t } from '@af/shared';
import { useEffect, useRef, useState } from 'react';
import { createStore, createdSessionFor } from './store.ts';
import { connectRelay } from './api.ts';
import { loadList, saveList } from './cache.ts';
import { SessionList } from './components/SessionList.tsx';
import { Banner } from './components/Banner.tsx';
import { TopBar } from './components/TopBar.tsx';
import { SessionView } from './components/SessionView.tsx';
import { NewSession } from './components/NewSession.tsx';
import { sessionFromHash } from './deeplink.ts';

const TOKEN_KEY = 'relay-token';
export function App() {
  const store = useRef(createStore()).current;
  const [, force] = useState(0);
  const [connected, setConnected] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [api, setApi] = useState<ReturnType<typeof connectRelay> | null>(null);
  // New session: the project it goes in, and our createSession reqId while the Mac answers.
  const [newFor, setNewFor] = useState<string | null>(null);
  const [newReq, setNewReq] = useState<string | null>(null);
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
  // `#session=<id>` deep link (the Ignition Android app). Held until the session arrives, then the hash is
  // cleared so the same link fired again still raises `hashchange`.
  const [linked, setLinked] = useState(() => sessionFromHash(location.hash));
  useEffect(() => {
    const onHash = () => setLinked(sessionFromHash(location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!linked || !st.sessions.some((s) => s.id === linked)) return;
    setOpen(linked); setNewFor(null);
    setLinked(null);
    history.replaceState(null, '', location.pathname + location.search);
  }, [linked, st.sessions]);
  const createdId = newReq ? createdSessionFor(st, newReq) : undefined;
  useEffect(() => {
    if (!createdId) return;
    setOpen(createdId); setNewFor(null); setNewReq(null);
  }, [createdId]);
  const startNew = (text: string) => {
    if (!api || !newFor) return;
    const reqId = `new:${Math.random().toString(36).slice(2)}`;
    setNewReq(reqId);
    api.send({ t: 'createSession', reqId, projectId: newFor, text });
  };
  // A reply is only broadcast live: a link drop while waiting loses it, so stop waiting and let the user check the list.
  const [lostReq, setLostReq] = useState<string | null>(null);
  useEffect(() => { if (!connected && newReq) { setLostReq(newReq); } }, [connected, newReq]);
  const newError = newReq ? st.createErrors[newReq] ?? (lostReq === newReq ? t('relay.lostCreating') : undefined) : undefined;
  return (
    <div className="app">
      <TopBar bridgeOnline={st.bridgeOnline} connected={connected} />
      <Banner bridgeOnline={st.bridgeOnline} connected={connected} />
      {open
        ? <SessionView store={store} api={api} sessionId={open} onBack={() => setOpen(null)} />
        : newFor
          ? <NewSession projectName={st.projects.find((p) => p.id === newFor)?.name ?? ''} onSend={startNew}
              onCancel={() => { setNewFor(null); setNewReq(null); }} pending={!!newReq && !newError} error={newError} offline={!connected} />
          : <div className="list-scroll"><SessionList sessions={st.sessions} interactions={st.interactions} projects={st.projects} groups={st.groups} synced={st.synced}
              onOpen={setOpen} onNew={st.bridgeOnline ? setNewFor : undefined} /></div>}
    </div>
  );
}
