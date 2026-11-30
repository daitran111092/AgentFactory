import { t } from '@af/shared';
import { THEMES, applyTheme, useTheme } from './index.ts';

export function ThemePicker() {
  const theme = useTheme();
  return (
    <select className="theme-select" data-testid="theme-select" aria-label={t('theme.skin')} title={t('theme.change')} value={theme} onChange={(e) => void applyTheme(e.target.value, true)}>
      {THEMES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
    </select>
  );
}
