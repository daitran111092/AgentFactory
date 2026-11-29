import { en } from './en.ts';

export { en };
export type MessageKey = keyof typeof en;
export type Catalog = Record<MessageKey, string>;

const catalogs: Record<string, Catalog> = { en };
let active = 'en';

export function setLocale(lang: string): void { active = Object.hasOwn(catalogs, lang) ? lang : 'en'; }
export function locale(): string { return active; }

/** Look up `key` in the active catalog → `en` → the key itself; fill `{name}` placeholders (unknown ones stay). */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const tpl = (catalogs[active] as Partial<Catalog>)[key] ?? (en as Catalog)[key] ?? key;
  if (!params) return tpl;
  return tpl.replace(/\{(\w+)\}/g, (m, name: string) => (params[name] !== undefined ? String(params[name]) : m));
}
