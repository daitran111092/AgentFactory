import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  visible INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), cwd TEXT NOT NULL,
  claude_session_id TEXT, runner TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
  last_error TEXT, permission_mode TEXT NOT NULL DEFAULT 'default', effort TEXT,
  favorite INTEGER NOT NULL DEFAULT 0, needs_review INTEGER NOT NULL DEFAULT 0,
  account_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, type TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_session ON events(session_id, seq);
CREATE TABLE IF NOT EXISTS interactions (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT, agent_ref TEXT,
  payload_json TEXT NOT NULL, status TEXT NOT NULL, answer_json TEXT, created_at TEXT NOT NULL, answered_at TEXT);
CREATE TABLE IF NOT EXISTS history_index (
  claude_session_id TEXT PRIMARY KEY, project_root TEXT NOT NULL, title TEXT NOT NULL, last_at TEXT NOT NULL,
  turns INTEGER NOT NULL, file TEXT NOT NULL UNIQUE, file_mtime REAL NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, config_dir TEXT, email TEXT, plan TEXT,
  logged_in INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL,
  five_hour_used REAL, five_hour_resets_at TEXT, week_used REAL, week_resets_at TEXT,
  usage_at TEXT, limited_until TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pinned_messages (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, pinned_at TEXT NOT NULL,
  PRIMARY KEY (session_id, seq));
`;

export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);
  return db;
}
