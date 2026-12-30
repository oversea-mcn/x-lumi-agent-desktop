import type { DatabaseSync } from "node:sqlite";
import type {
  ByokProviderId,
  EngineKind,
  LumiRunEvent,
  ModelConfig,
  RunDto,
  RunStatus,
  SessionDto,
  WorkspaceDto,
} from "@lumi-desktop/shared";

interface WorkspaceRow {
  id: string;
  name: string;
  brand_tag: string;
  root_dir: string;
  extra_mount_dirs_json: string;
  default_engine: string;
  default_model_json: string;
  created_at: number;
  updated_at: number;
}

interface SessionRow {
  id: string;
  workspace_id: string;
  title: string;
  engine_kind: string;
  external_session_id: string | null;
  parent_session_id: string | null;
  pinned_at: number | null;
  kind: string | null;
  created_at: number;
  updated_at: number;
}

interface LocalNotificationRow {
  id: string;
  workspace_id: string;
  task_id: string | null;
  session_id: string | null;
  level: string;
  title: string;
  body: string;
  read_at: number | null;
  created_at: number;
}

export interface LocalNotificationRecord {
  id: string;
  workspaceId: string;
  taskId: string | null;
  sessionId: string | null;
  level: "info" | "success" | "warn" | "error";
  title: string;
  body: string;
  readAt: number | null;
  createdAt: number;
}

interface MessageRow {
  id: number;
  session_id: string;
  run_id: string | null;
  role: string;
  content_text: string;
  meta_json: string;
  created_at: number;
}

interface RunRow {
  id: string;
  session_id: string;
  workspace_id: string;
  engine_kind: string;
  status: string;
  prompt: string;
  error_message: string | null;
  started_at: number;
  ended_at: number | null;
}

interface ProviderConfigRow {
  provider: string;
  base_url: string;
  default_model: string;
  has_api_key: number;
  updated_at: number;
}

export interface MessageRecord {
  id: number;
  sessionId: string;
  runId: string | null;
  role: "user" | "assistant" | "system";
  contentText: string;
  meta: Record<string, unknown>;
  createdAt: number;
}

export interface StoredRunEvent {
  seq: number;
  runId: string;
  event: LumiRunEvent;
}

export interface ProviderConfigRecord {
  provider: ByokProviderId;
  baseUrl: string;
  defaultModel: string;
  hasApiKey: boolean;
  updatedAt: number;
}

function toWorkspace(row: WorkspaceRow): WorkspaceDto {
  return {
    id: row.id,
    name: row.name,
    brandTag: row.brand_tag,
    rootDir: row.root_dir,
    extraMountDirs: JSON.parse(row.extra_mount_dirs_json) as string[],
    defaultEngine: row.default_engine as EngineKind,
    defaultModel: JSON.parse(row.default_model_json) as ModelConfig,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSession(row: SessionRow): SessionDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    engineKind: row.engine_kind as EngineKind,
    externalSessionId: row.external_session_id,
    parentSessionId: row.parent_session_id,
    pinnedAt: row.pinned_at ?? null,
    kind: row.kind === "task" ? "task" : "chat",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRun(row: RunRow): RunDto {
  return {
    id: row.id,
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    engineKind: row.engine_kind as EngineKind,
    status: row.status as RunStatus,
    prompt: row.prompt,
    errorMessage: row.error_message,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

export function listWorkspaces(sqlite: DatabaseSync): WorkspaceDto[] {
  const rows = sqlite
    .prepare("SELECT * FROM workspaces ORDER BY updated_at DESC")
    .all() as unknown as WorkspaceRow[];
  return rows.map(toWorkspace);
}

export function getWorkspace(sqlite: DatabaseSync, id: string): WorkspaceDto | null {
  const row = sqlite.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as unknown as
    | WorkspaceRow
    | undefined;
  return row ? toWorkspace(row) : null;
}

export function createWorkspace(
  sqlite: DatabaseSync,
  input: {
    id: string;
    name: string;
    brandTag?: string;
    rootDir: string;
    extraMountDirs?: string[];
    defaultEngine?: EngineKind;
    defaultModel: ModelConfig;
  },
): WorkspaceDto {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO workspaces (
        id, name, brand_tag, root_dir, extra_mount_dirs_json,
        default_engine, default_model_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.name,
      input.brandTag ?? "",
      input.rootDir,
      JSON.stringify(input.extraMountDirs ?? []),
      input.defaultEngine ?? "pi",
      JSON.stringify(input.defaultModel),
      now,
      now,
    );
  const created = getWorkspace(sqlite, input.id);
  if (!created) throw new Error(`创建工作区失败: ${input.id}`);
  return created;
}

export function updateWorkspace(
  sqlite: DatabaseSync,
  id: string,
  patch: Partial<{
    name: string;
    brandTag: string;
    rootDir: string;
    extraMountDirs: string[];
    defaultEngine: EngineKind;
    defaultModel: ModelConfig;
  }>,
): WorkspaceDto {
  const current = getWorkspace(sqlite, id);
  if (!current) throw new Error(`找不到工作区: ${id}`);
  const now = Date.now();
  sqlite
    .prepare(
      `UPDATE workspaces
       SET name = ?, brand_tag = ?, root_dir = ?, extra_mount_dirs_json = ?,
           default_engine = ?, default_model_json = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.name ?? current.name,
      patch.brandTag ?? current.brandTag,
      patch.rootDir ?? current.rootDir,
      JSON.stringify(patch.extraMountDirs ?? current.extraMountDirs),
      patch.defaultEngine ?? current.defaultEngine,
      JSON.stringify(patch.defaultModel ?? current.defaultModel),
      now,
      id,
    );
  const updated = getWorkspace(sqlite, id);
  if (!updated) throw new Error(`更新工作区失败: ${id}`);
  return updated;
}

export function listSessions(sqlite: DatabaseSync, workspaceId: string): SessionDto[] {
  const rows = sqlite
    .prepare(
      `SELECT * FROM sessions
       WHERE workspace_id = ?
       ORDER BY (pinned_at IS NULL) ASC, pinned_at DESC, updated_at DESC`,
    )
    .all(workspaceId) as unknown as SessionRow[];
  return rows.map(toSession);
}

export function getSession(sqlite: DatabaseSync, id: string): SessionDto | null {
  const row = sqlite.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as unknown as
    | SessionRow
    | undefined;
  return row ? toSession(row) : null;
}

export function createSession(
  sqlite: DatabaseSync,
  input: {
    id: string;
    workspaceId: string;
    title: string;
    engineKind?: EngineKind;
    parentSessionId?: string | null;
    kind?: "chat" | "task";
  },
): SessionDto {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO sessions (
        id, workspace_id, title, engine_kind, parent_session_id, kind, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.workspaceId,
      input.title,
      input.engineKind ?? "pi",
      input.parentSessionId ?? null,
      input.kind ?? "chat",
      now,
      now,
    );
  const created = getSession(sqlite, input.id);
  if (!created) throw new Error(`创建会话失败: ${input.id}`);
  return created;
}

export function updateSession(
  sqlite: DatabaseSync,
  sessionId: string,
  patch: { title?: string; pinnedAt?: number | null; kind?: "chat" | "task" },
): SessionDto {
  const current = getSession(sqlite, sessionId);
  if (!current) throw new Error(`找不到会话: ${sessionId}`);
  const nextTitle = patch.title !== undefined ? patch.title : current.title;
  const nextPinnedAt = patch.pinnedAt !== undefined ? patch.pinnedAt : (current.pinnedAt ?? null);
  const nextKind = patch.kind !== undefined ? patch.kind : (current.kind ?? "chat");
  sqlite
    .prepare("UPDATE sessions SET title = ?, pinned_at = ?, kind = ?, updated_at = ? WHERE id = ?")
    .run(nextTitle, nextPinnedAt, nextKind, Date.now(), sessionId);
  const updated = getSession(sqlite, sessionId);
  if (!updated) throw new Error(`更新会话失败: ${sessionId}`);
  return updated;
}

export function deleteSession(sqlite: DatabaseSync, sessionId: string): boolean {
  const res = sqlite.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
  return Number(res.changes) > 0;
}

function toLocalNotification(row: LocalNotificationRow): LocalNotificationRecord {
  const lvl =
    row.level === "success" || row.level === "warn" || row.level === "error" ? row.level : "info";
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    taskId: row.task_id,
    sessionId: row.session_id,
    level: lvl,
    title: row.title,
    body: row.body,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

export function createLocalNotification(
  sqlite: DatabaseSync,
  input: {
    id: string;
    workspaceId: string;
    taskId?: string | null;
    sessionId?: string | null;
    level?: "info" | "success" | "warn" | "error";
    title: string;
    body?: string;
  },
): LocalNotificationRecord {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO local_notifications (
        id, workspace_id, task_id, session_id, level, title, body, read_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .run(
      input.id,
      input.workspaceId,
      input.taskId ?? null,
      input.sessionId ?? null,
      input.level ?? "info",
      input.title,
      input.body ?? "",
      now,
    );
  const row = sqlite
    .prepare("SELECT * FROM local_notifications WHERE id = ?")
    .get(input.id) as unknown as LocalNotificationRow;
  return toLocalNotification(row);
}

export function listLocalNotifications(
  sqlite: DatabaseSync,
  workspaceId: string,
  limit = 50,
): LocalNotificationRecord[] {
  const rows = sqlite
    .prepare(
      "SELECT * FROM local_notifications WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .all(workspaceId, limit) as unknown as LocalNotificationRow[];
  return rows.map(toLocalNotification);
}

export function markLocalNotificationRead(sqlite: DatabaseSync, id: string): boolean {
  const res = sqlite
    .prepare("UPDATE local_notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?")
    .run(Date.now(), id);
  return Number(res.changes) > 0;
}

export function markAllLocalNotificationsRead(sqlite: DatabaseSync, workspaceId: string): number {
  const res = sqlite
    .prepare(
      "UPDATE local_notifications SET read_at = ? WHERE workspace_id = ? AND read_at IS NULL",
    )
    .run(Date.now(), workspaceId);
  return Number(res.changes);
}

export function updateSessionExternalId(
  sqlite: DatabaseSync,
  sessionId: string,
  externalSessionId: string | null,
): void {
  sqlite
    .prepare("UPDATE sessions SET external_session_id = ?, updated_at = ? WHERE id = ?")
    .run(externalSessionId, Date.now(), sessionId);
}

export function updateSessionEngineKind(
  sqlite: DatabaseSync,
  sessionId: string,
  engineKind: EngineKind,
): void {
  sqlite
    .prepare("UPDATE sessions SET engine_kind = ?, updated_at = ? WHERE id = ?")
    .run(engineKind, Date.now(), sessionId);
}

export function listMessages(sqlite: DatabaseSync, sessionId: string): MessageRecord[] {
  const rows = sqlite
    .prepare("SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC")
    .all(sessionId) as unknown as MessageRow[];
  return rows.map((r) => ({
    id: r.id,
    sessionId: r.session_id,
    runId: r.run_id,
    role: r.role as MessageRecord["role"],
    contentText: r.content_text,
    meta: JSON.parse(r.meta_json) as Record<string, unknown>,
    createdAt: r.created_at,
  }));
}

export function appendMessage(
  sqlite: DatabaseSync,
  input: {
    sessionId: string;
    runId?: string | null;
    role: "user" | "assistant" | "system";
    contentText: string;
    meta?: Record<string, unknown>;
  },
): MessageRecord {
  const now = Date.now();
  const res = sqlite
    .prepare(
      `INSERT INTO messages (session_id, run_id, role, content_text, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.sessionId,
      input.runId ?? null,
      input.role,
      input.contentText,
      JSON.stringify(input.meta ?? {}),
      now,
    );
  sqlite.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, input.sessionId);
  return {
    id: Number(res.lastInsertRowid),
    sessionId: input.sessionId,
    runId: input.runId ?? null,
    role: input.role,
    contentText: input.contentText,
    meta: input.meta ?? {},
    createdAt: now,
  };
}

export function createRun(
  sqlite: DatabaseSync,
  input: {
    id: string;
    sessionId: string;
    workspaceId: string;
    engineKind: EngineKind;
    prompt: string;
  },
): RunDto {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO runs (id, session_id, workspace_id, engine_kind, status, prompt, started_at)
       VALUES (?, ?, ?, ?, 'running', ?, ?)`,
    )
    .run(input.id, input.sessionId, input.workspaceId, input.engineKind, input.prompt, now);
  const created = getRun(sqlite, input.id);
  if (!created) throw new Error(`创建回合失败: ${input.id}`);
  return created;
}

export function getRun(sqlite: DatabaseSync, id: string): RunDto | null {
  const row = sqlite.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as
    | RunRow
    | undefined;
  return row ? toRun(row) : null;
}

export function finishRun(
  sqlite: DatabaseSync,
  id: string,
  status: Exclude<RunStatus, "running">,
  errorMessage?: string | null,
): void {
  sqlite
    .prepare("UPDATE runs SET status = ?, error_message = ?, ended_at = ? WHERE id = ?")
    .run(status, errorMessage ?? null, Date.now(), id);
}

export function appendRunEvent(sqlite: DatabaseSync, event: LumiRunEvent): StoredRunEvent {
  const res = sqlite
    .prepare("INSERT INTO run_events (run_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)")
    .run(event.runId, event.type, JSON.stringify(event), event.at);
  return {
    seq: Number(res.lastInsertRowid),
    runId: event.runId,
    event,
  };
}

export function listRunEvents(sqlite: DatabaseSync, runId: string, afterSeq = 0): StoredRunEvent[] {
  const rows = sqlite
    .prepare(
      "SELECT seq, run_id, payload_json FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC",
    )
    .all(runId, afterSeq) as unknown as Array<{
    seq: number;
    run_id: string;
    payload_json: string;
  }>;
  return rows.map((r) => ({
    seq: r.seq,
    runId: r.run_id,
    event: JSON.parse(r.payload_json) as LumiRunEvent,
  }));
}

export function upsertProviderConfig(
  sqlite: DatabaseSync,
  input: {
    provider: ByokProviderId;
    baseUrl: string;
    defaultModel: string;
    hasApiKey: boolean;
  },
): ProviderConfigRecord {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO provider_configs (provider, base_url, default_model, has_api_key, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET
         base_url = excluded.base_url,
         default_model = excluded.default_model,
         has_api_key = excluded.has_api_key,
         updated_at = excluded.updated_at`,
    )
    .run(input.provider, input.baseUrl, input.defaultModel, input.hasApiKey ? 1 : 0, now);
  return {
    provider: input.provider,
    baseUrl: input.baseUrl,
    defaultModel: input.defaultModel,
    hasApiKey: input.hasApiKey,
    updatedAt: now,
  };
}

export function listProviderConfigs(sqlite: DatabaseSync): ProviderConfigRecord[] {
  const rows = sqlite
    .prepare("SELECT * FROM provider_configs ORDER BY provider ASC")
    .all() as unknown as ProviderConfigRow[];
  return rows.map((r) => ({
    provider: r.provider as ByokProviderId,
    baseUrl: r.base_url,
    defaultModel: r.default_model,
    hasApiKey: Boolean(r.has_api_key),
    updatedAt: r.updated_at,
  }));
}

export function getAppSetting<T>(sqlite: DatabaseSync, key: string): T | null {
  const row = sqlite
    .prepare("SELECT value_json FROM app_settings WHERE key = ?")
    .get(key) as unknown as { value_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

export function setAppSetting(sqlite: DatabaseSync, key: string, value: unknown): void {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO app_settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), now);
}

export function updateAllWorkspacesDefaultEngine(
  sqlite: DatabaseSync,
  engineKind: EngineKind,
  modelId?: string | null,
): void {
  const now = Date.now();
  const rows = listWorkspaces(sqlite);
  for (const ws of rows) {
    const nextModel: ModelConfig =
      engineKind === "pi" && modelId ? { ...ws.defaultModel, modelId } : ws.defaultModel;
    sqlite
      .prepare(
        "UPDATE workspaces SET default_engine = ?, default_model_json = ?, updated_at = ? WHERE id = ?",
      )
      .run(engineKind, JSON.stringify(nextModel), now, ws.id);
  }
}
