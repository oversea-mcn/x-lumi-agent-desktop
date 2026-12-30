import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface DatabaseHandle {
  sqlite: DatabaseSync;
  close(): void;
}

const BOOTSTRAP_SQL = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  brand_tag TEXT NOT NULL DEFAULT '',
  root_dir TEXT NOT NULL,
  extra_mount_dirs_json TEXT NOT NULL DEFAULT '[]',
  default_engine TEXT NOT NULL DEFAULT 'pi',
  default_model_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  engine_kind TEXT NOT NULL DEFAULT 'pi',
  external_session_id TEXT,
  parent_session_id TEXT,
  pinned_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'chat',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions(workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id TEXT,
  role TEXT NOT NULL,
  content_text TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id ASC);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  engine_kind TEXT NOT NULL,
  status TEXT NOT NULL,
  prompt TEXT NOT NULL,
  error_message TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, started_at DESC);

CREATE TABLE IF NOT EXISTS run_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id, seq ASC);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  version INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT NOT NULL UNIQUE,
  summary TEXT NOT NULL,
  frozen_payload_json TEXT NOT NULL,
  result_json TEXT,
  error_message TEXT,
  signed_by TEXT,
  signed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at DESC);

CREATE TABLE IF NOT EXISTS provider_configs (
  provider TEXT PRIMARY KEY,
  base_url TEXT NOT NULL,
  default_model TEXT NOT NULL,
  has_api_key INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_docs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT 'brand_profile',
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_workspace ON knowledge_docs(workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL DEFAULT 1440,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  schedule_json TEXT,
  session_mode TEXT NOT NULL DEFAULT 'isolated',
  overlap_policy TEXT NOT NULL DEFAULT 'skip',
  delivery_policy_json TEXT,
  conversation_id TEXT,
  last_run_at INTEGER,
  next_run_at INTEGER,
  last_run_id TEXT,
  last_status TEXT,
  last_summary TEXT,
  last_error TEXT,
  finished_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON scheduled_tasks(workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS scheduled_task_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  trigger_source TEXT NOT NULL DEFAULT 'schedule',
  scheduled_for INTEGER,
  status TEXT NOT NULL,
  session_id TEXT,
  agent_run_id TEXT,
  summary TEXT,
  error TEXT,
  duration_ms INTEGER,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_runs_task ON scheduled_task_runs(task_id, started_at DESC);

CREATE TABLE IF NOT EXISTS local_notifications (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_id TEXT,
  session_id TEXT,
  level TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_local_notifications_ws ON local_notifications(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

function ensureSessionColumns(sqlite: DatabaseSync): void {
  const existing = new Set(
    (
      sqlite.prepare("PRAGMA table_info(sessions)").all() as unknown as Array<{
        name: string;
      }>
    ).map((r) => r.name),
  );
  if (!existing.has("pinned_at")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN pinned_at INTEGER;");
  }
  if (!existing.has("kind")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat';");
  }
}

function ensureScheduledTaskColumns(sqlite: DatabaseSync): void {
  const existing = new Set(
    (
      sqlite.prepare("PRAGMA table_info(scheduled_tasks)").all() as unknown as Array<{
        name: string;
      }>
    ).map((r) => r.name),
  );
  const additions: Array<[string, string]> = [
    ["status", "TEXT NOT NULL DEFAULT 'pending'"],
    ["schedule_json", "TEXT"],
    ["session_mode", "TEXT NOT NULL DEFAULT 'isolated'"],
    ["overlap_policy", "TEXT NOT NULL DEFAULT 'skip'"],
    ["delivery_policy_json", "TEXT"],
    ["conversation_id", "TEXT"],
    ["last_error", "TEXT"],
    ["finished_at", "INTEGER"],
    ["engine_kind", "TEXT"],
    ["model_id", "TEXT"],
  ];
  for (const [col, def] of additions) {
    if (!existing.has(col)) {
      sqlite.exec(`ALTER TABLE scheduled_tasks ADD COLUMN ${col} ${def};`);
    }
  }
}

export function openDatabase(dbPath: string): DatabaseHandle {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  sqlite.exec(BOOTSTRAP_SQL);
  ensureSessionColumns(sqlite);
  ensureScheduledTaskColumns(sqlite);

  return {
    sqlite,
    close: () => sqlite.close(),
  };
}
