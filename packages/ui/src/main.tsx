import { createRoot } from 'react-dom/client';
import { initToken } from './api.ts';
import { App } from './App.tsx';
import { Demo3D } from './components/Demo3D.tsx';
import './styles-theme.css';
import './styles-sz.css';
import './styles.css';
import './styles-sidebar.css';
import './styles-messages.css';
import './styles-turns.css';
import './styles-row.css';
import './styles-workflow.css';
import './styles-resize.css';
import './styles-desks.css';
import './styles-history.css';
import './themes/base.css';
import { applyTheme, loadTheme } from './themes/index.ts';

initToken();
// `?demo=3d`: the 3D skin on a scripted line, no session needed (review every scene, brainstorm → ready to launch).
const demo = new URLSearchParams(location.search).get('demo') === '3d';
// The saved skin's chunk first (a no-op for Shapez), so the first paint is already in it.
void applyTheme(loadTheme()).finally(() => createRoot(document.getElementById('root')!).render(demo ? <Demo3D /> : <App />));
