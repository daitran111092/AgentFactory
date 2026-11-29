import { createRoot } from 'react-dom/client';
import { initToken } from './api.ts';
import { App } from './App.tsx';
import './styles-theme.css';
import './styles-sz.css';
import './styles.css';
import './styles-sidebar.css';
import './styles-messages.css';
import './styles-turns.css';
import './styles-row.css';
import './styles-resize.css';
import './themes/themes.css';
import { applyTheme, loadTheme } from './themes/index.ts';

initToken();
applyTheme(loadTheme());
createRoot(document.getElementById('root')!).render(<App />);
