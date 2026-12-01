import { t, VENDOR_LABELS, VENDORS } from '@af/shared';
import { useEffect, useId, useMemo, useState } from 'react';
import type { EffortLevel, ModelOption, PermissionMode, Vendor } from '@af/shared';
import { Api } from '../api.ts';
import { store, useStore } from '../state/store.ts';
import { paneDrafts } from '../state/paneDrafts.ts';
import { loadNewSessionDefaults, saveNewSessionDefaults, type NewSessionDefaults } from '../state/settings.ts';
import { Composer, COMPOSER_PLACEHOLDER } from './Composer.tsx';
import { VendorMark } from './AccountCard.tsx';
import { isLimited } from './usageLevel.ts';
import { effortOptions, modeOptions, modelOptions } from './SessionControls.tsx';
import { Select } from './Select.tsx';

export interface NewSessionPreset { root?: string }

export function NewSession({ onCreated, preset, autoFocus = true, draftKey }: { onCreated(id: string): void; preset?: NewSessionPreset; autoFocus?: boolean; draftKey?: string }) {
  const uid = useId();
  const rootId = `${uid}-root`, rootsId = `${uid}-roots`, modeId = `${uid}-mode`, effortId = `${uid}-effort`, modelId = `${uid}-model`, modelsListId = `${uid}-models`;
  const saved = useMemo(() => (draftKey ? paneDrafts.get(draftKey) : undefined), []); // eslint-disable-line react-hooks/exhaustive-deps
  const projects = useStore((s) => s.projects);
  // Hidden projects are not offered (M7): hiding is undone from "+ Thư mục" (I5), or explicitly
  // below when the user types a hidden project's folder anyway.
  const list = useMemo(() => Object.values(projects).filter((p) => p.visible).sort((a, b) => a.name.localeCompare(b.name)), [projects]);
  const hiddenByRoot = useMemo(() => new Map(Object.values(projects).filter((p) => !p.visible).map((p) => [p.root, p] as const)), [projects]);
  const [root, setRoot] = useState(saved?.root ?? preset?.root ?? list[0]?.root ?? '');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  useEffect(() => { Api.suggestions().then(setSuggestions).catch(() => {}); }, []);
  const options = useMemo(
    () => [...new Set([...list.map((p) => p.root), ...suggestions])].filter((r) => !hiddenByRoot.has(r)),
    [list, suggestions, hiddenByRoot],
  );
  // A vendor is offered only when one of its accounts could run a session (logged in, not expired, not limited:
  // the daemon's hasUsable); Claude is always offered. The request carries the vendor shown, and the daemon
  // remembers it on create.
  const accounts = useStore((s) => s.accounts);
  const defaultVendor = useStore((s) => s.settings?.defaultVendor ?? 'claude');
  const usable = useMemo(() => {
    const has = (v: Vendor) => Object.values(accounts).some((a) => a.vendor === v && a.loggedIn && !a.authExpired && !isLimited(a));
    return { claude: true, codex: has('codex'), opencode: has('opencode') } satisfies Record<Vendor, boolean>;
  }, [accounts]);
  const offered = useMemo(() => VENDORS.filter((v) => usable[v]), [usable]);
  const [picked, setPicked] = useState<Vendor | null>(saved?.vendor ?? null);
  const vendor: Vendor = picked && offered.includes(picked) ? picked : offered.includes(defaultVendor) ? defaultVendor : 'claude';
  const [text, setText] = useState(saved?.text ?? '');
  useEffect(() => { if (draftKey) paneDrafts.set(draftKey, { text, root, vendor: picked ?? undefined }); }, [draftKey, text, root, picked]);
  const hiddenPick = hiddenByRoot.get(root.trim());
  const [settings, setSettings] = useState<NewSessionDefaults>(loadNewSessionDefaults);
  const pick = (patch: Partial<NewSessionDefaults>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveNewSessionDefaults(next); // remembered for the next "Session mới" (spec §3.4)
  };
  // Model: remembered per vendor (ids differ between Claude, Codex and OpenCode).
  const model = settings.models[vendor] ?? '';
  const pickModel = (id: string) => {
    const models = { ...settings.models };
    if (id.trim()) models[vendor] = id.trim(); else delete models[vendor];
    pick({ models });
  };
  const [vendorModels, setVendorModels] = useState<Partial<Record<Vendor, ModelOption[]>>>({});
  useEffect(() => {
    if (vendor === 'claude' || vendorModels[vendor]) return;
    let live = true;
    Api.models(vendor).then((list) => { if (live) setVendorModels((m) => ({ ...m, [vendor]: list })); }).catch(() => {});
    return () => { live = false; };
  }, [vendor]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="panel-page">
      <h1>{t('session.new')}</h1>
      <label htmlFor={rootId}>{t('project.folder')}</label>
      <input id={rootId} data-testid="project-root" list={rootsId} value={root} onChange={(e) => setRoot(e.target.value)} placeholder={t('project.folderPlaceholder')} />
      <datalist id={rootsId}>{options.map((o) => <option key={o} value={o} />)}</datalist>
      <p className="hint">{t('project.folderHint')}</p>
      {hiddenPick && (
        <p className="hint warn" data-testid="unhide-note">
          {t('project.hiddenNote', { name: hiddenPick.name })}
        </p>
      )}
      {offered.length > 1 && (
        <div className="vendor-toggle" role="radiogroup" aria-label="Vendor" data-testid="vendor-toggle">
          {offered.map((v) => (
            <button key={v} type="button" role="radio" aria-checked={vendor === v} aria-label={VENDOR_LABELS[v]}
              className={`btn xs${vendor === v ? ' on' : ''}`} onClick={() => setPicked(v)}>
              <VendorMark vendor={v} compact /> {VENDOR_LABELS[v]}
            </button>
          ))}
        </div>
      )}
      <div className="new-session-settings">
        {vendor !== 'codex' && <>
          <label htmlFor={modeId}>{t('session.permissionMode')}</label>
          <Select id={modeId} data-testid="new-mode-select" value={settings.permissionMode} options={modeOptions()}
            onChange={(v) => pick({ permissionMode: v as PermissionMode })} />
          <label htmlFor={effortId}>Effort</label>
          <Select id={effortId} data-testid="new-effort-select" value={settings.effort ?? ''} options={effortOptions()}
            onChange={(v) => pick({ effort: v === '' ? null : (v as EffortLevel) })} />
        </>}
        <label htmlFor={modelId}>{t('session.model')}</label>
        {vendor === 'claude' ? (
          <Select id={modelId} data-testid="new-model-select" value={model} options={modelOptions(model || null)}
            onChange={pickModel} />
        ) : (
          // Codex / OpenCode: long, account-dependent lists ⇒ a searchable field; empty = the CLI default.
          <>
            <input id={modelId} data-testid="new-model-input" list={modelsListId} value={model} placeholder={t('session.modelDefault')}
              spellCheck={false} autoComplete="off" onChange={(e) => pickModel(e.target.value)} />
            <datalist id={modelsListId}>{(vendorModels[vendor] ?? []).map((m) => <option key={m.id} value={m.id}>{m.label !== m.id ? m.label : undefined}</option>)}</datalist>
          </>
        )}
      </div>
      <Composer autoFocus={autoFocus} slashCommands={vendor === 'claude'} projectId={list.find((p) => p.root === root.trim())?.id} cwd={root.trim() || undefined} initialText={saved?.text} onTextChange={draftKey ? setText : undefined} placeholder={COMPOSER_PLACEHOLDER[vendor]} submitLabel={t('session.start')} onSubmit={async (input) => {
        const p = await Api.addProject(root.trim());
        store.set((s) => (s.projects[p.id] ? s : { ...s, projects: { ...s.projects, [p.id]: p } }));
        const s = await Api.createSession({ projectId: p.id, text: input.text, images: input.images, vendor, model: model.trim() || null,
          ...(vendor === 'codex' ? {} : { permissionMode: settings.permissionMode, effort: settings.effort }) });
        onCreated(s.id);
      }} />
    </section>
  );
}
