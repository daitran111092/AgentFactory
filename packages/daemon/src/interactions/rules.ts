import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function ruleFor(toolName: string, input: Record<string, unknown>): string {
  if (toolName === 'Bash' && typeof input.command === 'string') return `Bash(${input.command})`;
  if (toolName === 'WebFetch' && typeof input.url === 'string') {
    try { return `WebFetch(domain:${new URL(input.url).hostname})`; } catch { /* fall through */ }
  }
  return toolName;
}

/** Adds `rule` to permissions.allow in <cwd>/.claude/settings.local.json. Returns false if the file exists but is not valid JSON. */
export function addAllowRule(cwd: string, rule: string): boolean {
  const dir = join(cwd, '.claude');
  const file = join(dir, 'settings.local.json');
  let settings: Record<string, any> = {};
  if (existsSync(file)) {
    try { settings = JSON.parse(readFileSync(file, 'utf8')); } catch {
      console.warn(`[rules] ${file} is not valid JSON; not adding "${rule}"`);
      return false;
    }
  }
  settings.permissions ??= {};
  settings.permissions.allow ??= [];
  if (!settings.permissions.allow.includes(rule)) settings.permissions.allow.push(rule);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  return true;
}
