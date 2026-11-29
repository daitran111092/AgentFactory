import { useEffect, useMemo, useState } from 'react';
import type { EffortLevel, PermissionMode, Vendor } from '@af/shared';
import { Api } from '../api.ts';
import { store, useStore } from '../state/store.ts';
import { loadNewSessionDefaults, saveNewSessionDefaults, type NewSessionDefaults } from '../state/settings.ts';
import { Composer, COMPOSER_PLACEHOLDER } from './Composer.tsx';
import { VendorMark } from './AccountCard.tsx';
import { isLimited } from './usageLevel.ts';
import { EffortOptions, ModeOptions } from './SessionControls.tsx';

export interface NewSessionPreset { root?: string }

export function NewSession({ onCreated, preset }: { onCreated(id: string): void; preset?: NewSessionPreset }) {
  const projects = useStore((s) => s.projects);
  // Hidden projects are not offered (M7): hiding is undone from "+ Thư mục" (I5), or explicitly
  // below when the user types a hidden project's folder anyway.
  const list = useMemo(() => Object.values(projects).filter((p) => p.visible).sort((a, b) => a.name.localeCompare(b.name)), [projects]);
  const hiddenByRoot = useMemo(() => new Map(Object.values(projects).filter((p) => !p.visible).map((p) => [p.root, p] as const)), [projects]);
  const [root, setRoot] = useState(preset?.root ?? list[0]?.root ?? '');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  useEffect(() => { Api.suggestions().then(setSuggestions).catch(() => {}); }, []);
  const options = useMemo(
    () => [...new Set([...list.map((p) => p.root), ...suggestions])].filter((r) => !hiddenByRoot.has(r)),
    [list, suggestions, hiddenByRoot],
  );
  // The vendor choice is offered only when a Codex account could run a session (logged in, not expired, not limited:
  // the daemon's hasUsable); the request always carries the vendor shown, and the daemon remembers it on create.
  const accounts = useStore((s) => s.accounts);
  const defaultVendor = useStore((s) => s.settings?.defaultVendor ?? 'claude');
  const hasCodex = useMemo(() => Object.values(accounts).some((a) => a.vendor === 'codex' && a.loggedIn && !a.authExpired && !isLimited(a)), [accounts]);
  const [picked, setPicked] = useState<Vendor | null>(null);
  const vendor: Vendor = hasCodex ? picked ?? defaultVendor : 'claude';
  const hiddenPick = hiddenByRoot.get(root.trim());
  const [settings, setSettings] = useState<NewSessionDefaults>(loadNewSessionDefaults);
  const pick = (patch: Partial<NewSessionDefaults>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveNewSessionDefaults(next); // remembered for the next "Session mới" (spec §3.4)
  };

  return (
    <section className="panel-page">
      <h1>Session mới</h1>
      <label htmlFor="project-root">Thư mục dự án</label>
      <input id="project-root" data-testid="project-root" list="project-roots" value={root} onChange={(e) => setRoot(e.target.value)} placeholder="/Users/…/Projects/tên-dự-án" />
      <datalist id="project-roots">{options.map((o) => <option key={o} value={o} />)}</datalist>
      <p className="hint">Gợi ý lấy từ các thư mục bạn từng chạy Claude Code.</p>
      {hiddenPick && (
        <p className="hint warn" data-testid="unhide-note">
          Project <b>{hiddenPick.name}</b> đang bị ẩn. Bắt đầu session sẽ hiện lại project này trong danh sách.
        </p>
      )}
      {hasCodex && (
        <div className="vendor-toggle" role="radiogroup" aria-label="Vendor" data-testid="vendor-toggle">
          {(['claude', 'codex'] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={vendor === v} aria-label={v === 'codex' ? 'Codex' : 'Claude'}
              className={`btn xs${vendor === v ? ' on' : ''}`} onClick={() => setPicked(v)}>
              <VendorMark vendor={v} compact /> {v === 'codex' ? 'Codex' : 'Claude'}
            </button>
          ))}
        </div>
      )}
      {vendor === 'claude' && <div className="new-session-settings">
        <label htmlFor="new-mode">Chế độ quyền</label>
        <select id="new-mode" data-testid="new-mode-select" value={settings.permissionMode}
          onChange={(e) => pick({ permissionMode: e.target.value as PermissionMode })}>
          <ModeOptions />
        </select>
        <label htmlFor="new-effort">Effort</label>
        <select id="new-effort" data-testid="new-effort-select" value={settings.effort ?? ''}
          onChange={(e) => pick({ effort: e.target.value === '' ? null : (e.target.value as EffortLevel) })}>
          <EffortOptions />
        </select>
      </div>}
      <Composer autoFocus placeholder={COMPOSER_PLACEHOLDER[vendor]} submitLabel="Bắt đầu" onSubmit={async (input) => {
        const p = await Api.addProject(root.trim());
        store.set((s) => (s.projects[p.id] ? s : { ...s, projects: { ...s.projects, [p.id]: p } }));
        const s = await Api.createSession({ projectId: p.id, text: input.text, images: input.images, vendor, ...(vendor === 'claude' ? { permissionMode: settings.permissionMode, effort: settings.effort } : {}) });
        onCreated(s.id);
      }} />
    </section>
  );
}
