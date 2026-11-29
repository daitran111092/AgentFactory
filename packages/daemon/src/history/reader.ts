import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import readline from 'node:readline';
import type { AppEventBody, HistoryEntry } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import { StreamTranslator, isNoiseText, type CliLine } from '../runner/translate.ts';
import { titleFrom } from '../sessions/manager.ts';

const unparsable = new Map<string, number>();

async function* jsonLines(file: string): AsyncGenerator<any> {
  const rl = readline.createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const raw of rl) {
    if (!raw.trim()) continue;
    try { yield JSON.parse(raw); } catch { /* skip corrupt line */ }
  }
}

function userText(o: any): string {
  const c = o.message?.content;
  const t = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n') : '';
  return t.trim() && !isNoiseText(t) ? t.trim() : '';
}

export async function parseHistoryFile(file: string): Promise<HistoryEntry | null> {
  let sessionId: string | null = null, cwd: string | null = null, title = '', lastAt = '', turns = 0;
  for await (const o of jsonLines(file)) {
    if (!sessionId && typeof o.sessionId === 'string') sessionId = o.sessionId;
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
    if (typeof o.timestamp === 'string') lastAt = o.timestamp;
    if (o.type === 'user' && !o.isMeta && !o.isSidechain) {
      const text = userText(o);
      if (text) { turns++; if (!title) title = titleFrom(text); }
    }
  }
  if (!cwd) return null;
  return { claudeSessionId: sessionId ?? basename(file, '.jsonl'), projectRoot: cwd, title: title || '(không có tiêu đề)',
    lastAt: lastAt || new Date(statSync(file).mtimeMs).toISOString(), turns, file };
}

export async function scanHistory(repo: Repo, projectsDir: string): Promise<HistoryEntry[]> {
  if (!existsSync(projectsDir)) return [];
  for (const dir of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const full = join(projectsDir, dir.name);
    let files: string[] = [];
    try { files = readdirSync(full); } catch (err) {
      console.warn('[history] skipping', full, (err as Error).message);
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const file = join(full, f);
      try {
        const mtime = statSync(file).mtimeMs;
        const cached = repo.getHistoryByFile(file);
        if (cached && cached.fileMtime === mtime) continue;
        if (unparsable.get(file) === mtime) continue;
        const entry = await parseHistoryFile(file);
        if (entry) repo.upsertHistory(entry, mtime);
        else unparsable.set(file, mtime);
      } catch (err) {
        console.warn('[history] skipping', file, (err as Error).message);
      }
    }
  }
  return repo.listHistory();
}

/** Transcript line types the translator reads: the conversation, plus where the CLI stores queued <task-notification>s. */
const REPLAYED = new Set(['user', 'assistant', 'attachment', 'queue-operation']);

/** Replays a CLI transcript as app events. Unless `live` (a session is still running this conversation), a subagent with
 *  no recorded end is finished at the end of the file: history is a view of the past — nothing in it is still working. */
export async function readTranscript(file: string, sessionId: string, limit = 500, opts: { live?: boolean } = {}): Promise<AppEventBody[]> {
  return new Promise((resolve, reject) => {
    const tr = new StreamTranslator(sessionId, { emitUserText: true });
    const out: AppEventBody[] = [];
    (async () => {
      try {
        for await (const o of jsonLines(file)) {
          if (o.isSidechain) continue;
          if (REPLAYED.has(o.type)) out.push(...tr.translate(o as CliLine));
        }
        if (!opts.live) out.push(...tr.finishRunning());
        resolve(out.slice(-limit));
      } catch (err) {
        reject(err);
      }
    })();
  });
}

export function projectSuggestions(repo: Repo): string[] {
  const seen = new Set<string>();
  for (const e of repo.listHistory()) if (!seen.has(e.projectRoot) && existsSync(e.projectRoot)) seen.add(e.projectRoot);
  return [...seen];
}

export function buildContinuationPrompt(bodies: AppEventBody[], next: string, maxChars = 8000): string {
  const lines: string[] = [];
  for (const b of bodies) {
    if (b.t === 'message.user') lines.push(`Người dùng: ${b.text}`);
    else if (b.t === 'message.assistant' && b.agentRef === 'main') lines.push(`Claude: ${b.text}`);
  }
  let context = lines.join('\n\n');
  if (context.length > maxChars) context = '…' + context.slice(-maxChars);
  return `Đây là phần cuối của một cuộc hội thoại trước đó trong dự án này, để bạn nắm ngữ cảnh:\n\n<previous-conversation>\n${context}\n</previous-conversation>\n\nTiếp tục từ đó:\n\n${next}`;
}
