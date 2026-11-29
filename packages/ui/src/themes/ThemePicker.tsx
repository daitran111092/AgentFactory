import { THEMES, applyTheme, useTheme } from './index.ts';

export function ThemePicker() {
  const theme = useTheme();
  return (
    <label className="theme-picker" title="Đổi skin">
      <span aria-hidden="true">🎨 Skin</span>
      <select className="theme-select" data-testid="theme-select" aria-label="Skin" value={theme} onChange={(e) => applyTheme(e.target.value, true)}>
        {THEMES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
      </select>
    </label>
  );
}
