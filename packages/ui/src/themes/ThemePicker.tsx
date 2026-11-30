import { t } from '@af/shared';
import { Select } from '../components/Select.tsx';
import { THEMES, applyTheme, useTheme } from './index.ts';

export function ThemePicker() {
  const theme = useTheme();
  return (
    <Select className="theme-select" data-testid="theme-select" aria-label={t('theme.skin')} title={t('theme.change')} value={theme}
      onChange={(v) => void applyTheme(v, true)} options={THEMES.map((th) => ({ value: th.id, label: th.label }))} />
  );
}
