import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  aidlc TEXT NOT NULL DEFAULT 'none', visible INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), slice_id TEXT, cwd TEXT NOT NULL,
  claude_session_id TEXT, runner TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL,
  role TEXT, work_item_id TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
  last_error TEXT, permission_mode TEXT NOT NULL DEFAULT 'default', effort TEXT,
  favorite INTEGER NOT NULL DEFAULT 0,
  account_id TEXT,
  account_pinned INTEGER NOT NULL DEFAULT 0, ctx_used INTEGER, ctx_window INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, type TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_session ON events(session_id, seq);
CREATE TABLE IF NOT EXISTS interactions (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, project_id TEXT NOT NULL, slice_id TEXT, session_id TEXT, agent_ref TEXT,
  payload_json TEXT NOT NULL, status TEXT NOT NULL, answer_json TEXT, created_at TEXT NOT NULL, answered_at TEXT);
CREATE TABLE IF NOT EXISTS slices_cache (
  project_id TEXT NOT NULL, slice_id TEXT NOT NULL, json TEXT NOT NULL, source_mtime REAL NOT NULL, parsed_at TEXT NOT NULL,
  PRIMARY KEY (project_id, slice_id));
CREATE TABLE IF NOT EXISTS history_index (
  claude_session_id TEXT PRIMARY KEY, project_root TEXT NOT NULL, title TEXT NOT NULL, last_at TEXT NOT NULL,
  turns INTEGER NOT NULL, file TEXT NOT NULL UNIQUE, file_mtime REAL NOT NULL);
CREATE TABLE IF NOT EXISTS work_items (
  id TEXT PRIMARY KEY, slice_id TEXT NOT NULL, stage TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL,
  depends_on_json TEXT NOT NULL DEFAULT '[]', worktree_path TEXT, attempts INTEGER NOT NULL DEFAULT 0, session_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, config_dir TEXT, email TEXT, plan TEXT,
  logged_in INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL,
  five_hour_used REAL, five_hour_resets_at TEXT, week_used REAL, week_resets_at TEXT,
  usage_at TEXT, limited_until TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS zone_aliases (
  project_id TEXT NOT NULL, raw_key TEXT NOT NULL, zone_key TEXT NOT NULL, label TEXT,
  PRIMARY KEY (project_id, raw_key));
CREATE TABLE IF NOT EXISTS session_lines (
  session_id TEXT PRIMARY KEY, dto_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS confirmed_units (
  session_id TEXT, unit_id TEXT, at TEXT, PRIMARY KEY (session_id, unit_id));
CREATE TABLE IF NOT EXISTS work_units (
  id TEXT PRIMARY KEY, project_root TEXT NOT NULL, path TEXT NOT NULL, last_text TEXT NOT NULL, section TEXT NOT NULL,
  first_seen TEXT NOT NULL, last_seen TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pinned_messages (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, pinned_at TEXT NOT NULL,
  PRIMARY KEY (session_id, seq));
CREATE TABLE IF NOT EXISTS closed_tasks (
  session_id TEXT NOT NULL, unit_id TEXT NOT NULL, closed_at TEXT NOT NULL, PRIMARY KEY (session_id, unit_id));
CREATE TABLE IF NOT EXISTS pr_calls (
  session_id TEXT NOT NULL, call_seq INTEGER NOT NULL, repo TEXT, number INTEGER, status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, call_seq));
CREATE TABLE IF NOT EXISTS pr_watch (
  repo TEXT NOT NULL, number INTEGER NOT NULL, url TEXT NOT NULL, base TEXT, pr_state TEXT NOT NULL,
  merge_sha TEXT, merged_at TEXT, ci_state TEXT, ci_desc TEXT, ci_url TEXT, ci_started_at TEXT, ci_finished_at TEXT,
  done INTEGER NOT NULL DEFAULT 0, next_poll_at INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
  PRIMARY KEY (repo, number));
CREATE TABLE IF NOT EXISTS session_groups (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS work_units_path ON work_units(path);
DROP TABLE IF EXISTS workflows;
`;

/** Columns added after a DB may already exist (CREATE TABLE IF NOT EXISTS won't add them to an old table). */
const ADDED_COLUMNS: Record<string, [name: string, decl: string][]> = {
  sessions: [
    ['permission_mode', "TEXT NOT NULL DEFAULT 'default'"],
    ['effort', 'TEXT'],
    ['model', 'TEXT'],
    ['favorite', 'INTEGER NOT NULL DEFAULT 0'],
    ['needs_review', 'INTEGER NOT NULL DEFAULT 0'],
    ['vendor', "TEXT NOT NULL DEFAULT 'claude'"],
    ['account_id', 'TEXT'],
    ['account_pinned', 'INTEGER NOT NULL DEFAULT 0'],
    ['ctx_used', 'INTEGER'],
    ['ctx_window', 'INTEGER'],
    ['ctx_cached', 'INTEGER'],
    ['group_id', 'TEXT'],
    ['archived_at', 'TEXT'],
    ['parent_id', 'TEXT'],
    ['following', 'INTEGER DEFAULT 0'],
    ['family_color', 'TEXT'],
    ['in_review', 'INTEGER NOT NULL DEFAULT 0'],
  ],
  accounts: [
    ['auth_expired', 'INTEGER NOT NULL DEFAULT 0'],
    ['vendor', "TEXT NOT NULL DEFAULT 'claude'"],
  ],
  projects: [
    ['hub_name', 'TEXT'],
    ['hub_icon', 'TEXT'],
    ['hub_icon_version', 'TEXT'],
    ['hub_prompted', 'INTEGER NOT NULL DEFAULT 0'],
    ['hub_id_hint', 'TEXT'],
    ['operating_model', 'TEXT'],
    ['inactive_at', 'TEXT'],
    ['account_id', 'TEXT'],
  ],
};

function migrate(db: Db): void {
  for (const [table, cols] of Object.entries(ADDED_COLUMNS)) {
    const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    for (const [name, decl] of cols) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${decl}`);
  }
}

export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}
