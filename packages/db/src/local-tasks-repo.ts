import type { DatabaseSync } from "node:sqlite";

export type LocalTaskStatus =
  | "pending"
  | "running"
  | "waiting"
  | "paused"
  | "completed"
  | "failed"
  | "canceled";

export type LocalTaskRunStatus = "running" | "succeeded" | "failed" | "skipped" | "canceled";

export interface LocalTaskRecord {
  id: string;
  workspaceId: string;
  name: string;
  prompt: string;
  intervalMinutes: number;
  enabled: boolean;
  status: LocalTaskStatus;
  scheduleJson: string | null;
  sessionMode: "isolated" | "shared";
  overlapPolicy: "skip" | "allow";
  deliveryPolicyJson: string | null;
  conversationId: string | null;
  engineKind: string | null;
  modelId: string | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastRunId: string | null;
  lastStatus: string | null;
  lastSummary: string | null;
  lastError: string | null;
  finishedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface LocalTaskRunRecord {
  id: string;
  taskId: string;
  workspaceId: string;
  triggerSource: "cron" | "schedule" | "manual" | "retry";
  scheduledFor: number | null;
  status: LocalTaskRunStatus;
  sessionId: string | null;
  agentRunId: string | null;
  summary: string | null;
  error: string | null;
  durationMs: number | null;
  startedAt: number;
  finishedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

interface RawLocalTaskRow {
  id: string;
  workspace_id: string;
  name: string;
  prompt: string;
  interval_minutes: number;
  enabled: number;
  status: string | null;
  schedule_json: string | null;
  session_mode: string | null;
  overlap_policy: string | null;
  delivery_policy_json: string | null;
  conversation_id: string | null;
  engine_kind: string | null;
  model_id: string | null;
  last_run_at: number | null;
  next_run_at: number | null;
  last_run_id: string | null;
  last_status: string | null;
  last_summary: string | null;
  last_error: string | null;
  finished_at: number | null;
  created_at: number;
  updated_at: number;
}

interface RawLocalTaskRunRow {
  id: string;
  task_id: string;
  workspace_id: string;
  trigger_source: string;
  scheduled_for: number | null;
  status: string;
  session_id: string | null;
  agent_run_id: string | null;
  summary: string | null;
  error: string | null;
  duration_ms: number | null;
  started_at: number;
  finished_at: number | null;
  created_at: number;
  updated_at: number;
}

function normalizeStatus(row: RawLocalTaskRow): LocalTaskStatus {
  const s = row.status;
  if (
    s === "pending" ||
    s === "running" ||
    s === "waiting" ||
    s === "paused" ||
    s === "completed" ||
    s === "failed" ||
    s === "canceled"
  ) {
    return s;
  }
  return row.enabled ? "pending" : "paused";
}

function toRecord(row: RawLocalTaskRow): LocalTaskRecord {
  const status = normalizeStatus(row);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    prompt: row.prompt,
    intervalMinutes: row.interval_minutes,
    enabled: Boolean(row.enabled),
    status,
    scheduleJson: row.schedule_json,
    sessionMode: row.session_mode === "shared" ? "shared" : "isolated",
    overlapPolicy: row.overlap_policy === "allow" ? "allow" : "skip",
    deliveryPolicyJson: row.delivery_policy_json,
    conversationId: row.conversation_id,
    engineKind: row.engine_kind ?? null,
    modelId: row.model_id ?? null,
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    lastRunId: row.last_run_id,
    lastStatus: row.last_status,
    lastSummary: row.last_summary,
    lastError: row.last_error,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRunRecord(row: RawLocalTaskRunRow): LocalTaskRunRecord {
  const src = row.trigger_source;
  const triggerSource: "cron" | "schedule" | "manual" | "retry" =
    src === "manual" || src === "retry" || src === "cron" ? src : "schedule";
  const st = row.status;
  const status: LocalTaskRunStatus =
    st === "running" ||
    st === "succeeded" ||
    st === "failed" ||
    st === "skipped" ||
    st === "canceled"
      ? st
      : "failed";
  return {
    id: row.id,
    taskId: row.task_id,
    workspaceId: row.workspace_id,
    triggerSource,
    scheduledFor: row.scheduled_for,
    status,
    sessionId: row.session_id,
    agentRunId: row.agent_run_id,
    summary: row.summary,
    error: row.error,
    durationMs: row.duration_ms,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listLocalTasks(sqlite: DatabaseSync, workspaceId: string): LocalTaskRecord[] {
  const rows = sqlite
    .prepare("SELECT * FROM scheduled_tasks WHERE workspace_id = ? ORDER BY updated_at DESC")
    .all(workspaceId) as unknown as RawLocalTaskRow[];
  return rows.map(toRecord);
}

export function getLocalTask(sqlite: DatabaseSync, id: string): LocalTaskRecord | null {
  const row = sqlite.prepare("SELECT * FROM scheduled_tasks WHERE id = ?").get(id) as unknown as
    | RawLocalTaskRow
    | undefined;
  return row ? toRecord(row) : null;
}

export function createLocalTask(
  sqlite: DatabaseSync,
  input: {
    id: string;
    workspaceId: string;
    name: string;
    prompt: string;
    intervalMinutes: number;
    enabled: boolean;
    status: LocalTaskStatus;
    scheduleJson: string | null;
    sessionMode: "isolated" | "shared";
    overlapPolicy: "skip" | "allow";
    deliveryPolicyJson: string | null;
    engineKind?: string | null;
    modelId?: string | null;
    nextRunAt: number | null;
  },
): LocalTaskRecord {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO scheduled_tasks (
        id, workspace_id, name, prompt, interval_minutes, enabled,
        status, schedule_json, session_mode, overlap_policy, delivery_policy_json,
        engine_kind, model_id, next_run_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.workspaceId,
      input.name,
      input.prompt,
      input.intervalMinutes,
      input.enabled ? 1 : 0,
      input.status,
      input.scheduleJson,
      input.sessionMode,
      input.overlapPolicy,
      input.deliveryPolicyJson,
      input.engineKind ?? null,
      input.modelId ?? null,
      input.nextRunAt,
      now,
      now,
    );
  const created = getLocalTask(sqlite, input.id);
  if (!created) throw new Error(`创建本地定时任务失败: ${input.id}`);
  return created;
}

export function updateLocalTask(
  sqlite: DatabaseSync,
  id: string,
  patch: Partial<{
    name: string;
    prompt: string;
    intervalMinutes: number;
    enabled: boolean;
    status: LocalTaskStatus;
    scheduleJson: string | null;
    sessionMode: "isolated" | "shared";
    overlapPolicy: "skip" | "allow";
    deliveryPolicyJson: string | null;
    conversationId: string | null;
    engineKind: string | null;
    modelId: string | null;
    lastRunAt: number | null;
    nextRunAt: number | null;
    lastRunId: string | null;
    lastStatus: string | null;
    lastSummary: string | null;
    lastError: string | null;
    finishedAt: number | null;
  }>,
): LocalTaskRecord {
  const cur = getLocalTask(sqlite, id);
  if (!cur) throw new Error(`找不到本地定时任务: ${id}`);
  const now = Date.now();
  sqlite
    .prepare(
      `UPDATE scheduled_tasks
       SET name = ?, prompt = ?, interval_minutes = ?, enabled = ?,
           status = ?, schedule_json = ?, session_mode = ?, overlap_policy = ?,
           delivery_policy_json = ?, conversation_id = ?, engine_kind = ?, model_id = ?,
           last_run_at = ?, next_run_at = ?, last_run_id = ?,
           last_status = ?, last_summary = ?, last_error = ?, finished_at = ?,
           updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.name ?? cur.name,
      patch.prompt ?? cur.prompt,
      patch.intervalMinutes ?? cur.intervalMinutes,
      (patch.enabled ?? cur.enabled) ? 1 : 0,
      patch.status ?? cur.status,
      patch.scheduleJson !== undefined ? patch.scheduleJson : cur.scheduleJson,
      patch.sessionMode ?? cur.sessionMode,
      patch.overlapPolicy ?? cur.overlapPolicy,
      patch.deliveryPolicyJson !== undefined ? patch.deliveryPolicyJson : cur.deliveryPolicyJson,
      patch.conversationId !== undefined ? patch.conversationId : cur.conversationId,
      patch.engineKind !== undefined ? patch.engineKind : cur.engineKind,
      patch.modelId !== undefined ? patch.modelId : cur.modelId,
      patch.lastRunAt !== undefined ? patch.lastRunAt : cur.lastRunAt,
      patch.nextRunAt !== undefined ? patch.nextRunAt : cur.nextRunAt,
      patch.lastRunId !== undefined ? patch.lastRunId : cur.lastRunId,
      patch.lastStatus !== undefined ? patch.lastStatus : cur.lastStatus,
      patch.lastSummary !== undefined ? patch.lastSummary : cur.lastSummary,
      patch.lastError !== undefined ? patch.lastError : cur.lastError,
      patch.finishedAt !== undefined ? patch.finishedAt : cur.finishedAt,
      now,
      id,
    );
  const updated = getLocalTask(sqlite, id);
  if (!updated) throw new Error(`更新本地定时任务失败: ${id}`);
  return updated;
}

export function deleteLocalTask(sqlite: DatabaseSync, id: string): boolean {
  const res = sqlite.prepare("DELETE FROM scheduled_tasks WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

export function listDueLocalTasks(sqlite: DatabaseSync, now = Date.now()): LocalTaskRecord[] {
  const rows = sqlite
    .prepare(
      `SELECT * FROM scheduled_tasks
       WHERE enabled = 1
         AND status IN ('pending', 'waiting')
         AND next_run_at IS NOT NULL
         AND next_run_at <= ?
       ORDER BY next_run_at ASC`,
    )
    .all(now) as unknown as RawLocalTaskRow[];
  return rows.map(toRecord);
}

export function createLocalTaskRun(
  sqlite: DatabaseSync,
  input: {
    id: string;
    taskId: string;
    workspaceId: string;
    triggerSource: "cron" | "schedule" | "manual" | "retry";
    scheduledFor: number | null;
    status: LocalTaskRunStatus;
    sessionId: string | null;
    agentRunId: string | null;
    startedAt?: number;
  },
): LocalTaskRunRecord {
  const now = input.startedAt ?? Date.now();
  sqlite
    .prepare(
      `INSERT INTO scheduled_task_runs (
        id, task_id, workspace_id, trigger_source, scheduled_for, status,
        session_id, agent_run_id, started_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.taskId,
      input.workspaceId,
      input.triggerSource,
      input.scheduledFor,
      input.status,
      input.sessionId,
      input.agentRunId,
      now,
      now,
      now,
    );
  const created = getLocalTaskRun(sqlite, input.id);
  if (!created) throw new Error(`创建定时任务运行记录失败: ${input.id}`);
  return created;
}

export function updateLocalTaskRun(
  sqlite: DatabaseSync,
  id: string,
  patch: Partial<{
    status: LocalTaskRunStatus;
    sessionId: string | null;
    agentRunId: string | null;
    summary: string | null;
    error: string | null;
    durationMs: number | null;
    finishedAt: number | null;
  }>,
): LocalTaskRunRecord {
  const cur = getLocalTaskRun(sqlite, id);
  if (!cur) throw new Error(`找不到任务运行记录: ${id}`);
  const now = Date.now();
  sqlite
    .prepare(
      `UPDATE scheduled_task_runs
       SET status = ?, session_id = ?, agent_run_id = ?,
           summary = ?, error = ?, duration_ms = ?, finished_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.status ?? cur.status,
      patch.sessionId !== undefined ? patch.sessionId : cur.sessionId,
      patch.agentRunId !== undefined ? patch.agentRunId : cur.agentRunId,
      patch.summary !== undefined ? patch.summary : cur.summary,
      patch.error !== undefined ? patch.error : cur.error,
      patch.durationMs !== undefined ? patch.durationMs : cur.durationMs,
      patch.finishedAt !== undefined ? patch.finishedAt : cur.finishedAt,
      now,
      id,
    );
  const updated = getLocalTaskRun(sqlite, id);
  if (!updated) throw new Error(`更新任务运行记录失败: ${id}`);
  return updated;
}

export function getLocalTaskRun(sqlite: DatabaseSync, id: string): LocalTaskRunRecord | null {
  const row = sqlite.prepare("SELECT * FROM scheduled_task_runs WHERE id = ?").get(id) as unknown as
    | RawLocalTaskRunRow
    | undefined;
  return row ? toRunRecord(row) : null;
}

export function listLocalTaskRuns(
  sqlite: DatabaseSync,
  taskId: string,
  limit = 50,
): LocalTaskRunRecord[] {
  const rows = sqlite
    .prepare("SELECT * FROM scheduled_task_runs WHERE task_id = ? ORDER BY started_at DESC LIMIT ?")
    .all(taskId, Math.max(1, Math.min(limit, 200))) as unknown as RawLocalTaskRunRow[];
  return rows.map(toRunRecord);
}

/** 启动时回收因应用关闭/崩溃中断的 running 任务记录（绝不自动重试）。 */
export function recoverStaleLocalTaskRuns(sqlite: DatabaseSync): number {
  const now = Date.now();
  const runRes = sqlite
    .prepare(
      `UPDATE scheduled_task_runs
       SET status = 'failed', error = '应用重启导致本次执行中断', finished_at = ?, updated_at = ?
       WHERE status = 'running'`,
    )
    .run(now, now);
  sqlite
    .prepare(
      `UPDATE scheduled_tasks
       SET status = CASE WHEN enabled = 1 THEN 'pending' ELSE 'paused' END,
           last_status = 'failed',
           last_error = '应用重启导致上次执行中断',
           updated_at = ?
       WHERE status = 'running'`,
    )
    .run(now);
  return Number(runRes.changes);
}
