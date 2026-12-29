import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeCategory, KnowledgeDocDto, ScheduledTaskDto } from "@lumi-desktop/shared";

interface KnowledgeRow {
  id: string;
  workspace_id: string;
  category: string;
  title: string;
  content: string;
  created_at: number;
  updated_at: number;
}

interface TaskRow {
  id: string;
  workspace_id: string;
  name: string;
  prompt: string;
  interval_minutes: number;
  enabled: number;
  last_run_at: number | null;
  next_run_at: number | null;
  last_run_id: string | null;
  last_status: string | null;
  last_summary: string | null;
  created_at: number;
  updated_at: number;
}

function toKnowledge(row: KnowledgeRow): KnowledgeDocDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    category: row.category as KnowledgeCategory,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTask(row: TaskRow): ScheduledTaskDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    prompt: row.prompt,
    intervalMinutes: row.interval_minutes,
    enabled: Boolean(row.enabled),
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    lastRunId: row.last_run_id,
    lastStatus: row.last_status,
    lastSummary: row.last_summary,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listKnowledgeDocs(sqlite: DatabaseSync, workspaceId: string): KnowledgeDocDto[] {
  const rows = sqlite
    .prepare("SELECT * FROM knowledge_docs WHERE workspace_id = ? ORDER BY updated_at DESC")
    .all(workspaceId) as unknown as KnowledgeRow[];
  return rows.map(toKnowledge);
}

export function getKnowledgeDoc(sqlite: DatabaseSync, id: string): KnowledgeDocDto | null {
  const row = sqlite.prepare("SELECT * FROM knowledge_docs WHERE id = ?").get(id) as unknown as
    | KnowledgeRow
    | undefined;
  return row ? toKnowledge(row) : null;
}

export function createKnowledgeDoc(
  sqlite: DatabaseSync,
  input: {
    id: string;
    workspaceId: string;
    category: KnowledgeCategory;
    title: string;
    content: string;
  },
): KnowledgeDocDto {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO knowledge_docs (id, workspace_id, category, title, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(input.id, input.workspaceId, input.category, input.title, input.content, now, now);
  const created = getKnowledgeDoc(sqlite, input.id);
  if (!created) throw new Error(`创建知识库文档失败: ${input.id}`);
  return created;
}

export function updateKnowledgeDoc(
  sqlite: DatabaseSync,
  id: string,
  patch: Partial<{ category: KnowledgeCategory; title: string; content: string }>,
): KnowledgeDocDto {
  const current = getKnowledgeDoc(sqlite, id);
  if (!current) throw new Error(`找不到知识库文档: ${id}`);
  const now = Date.now();
  sqlite
    .prepare(
      `UPDATE knowledge_docs SET category = ?, title = ?, content = ?, updated_at = ? WHERE id = ?`,
    )
    .run(
      patch.category ?? current.category,
      patch.title ?? current.title,
      patch.content ?? current.content,
      now,
      id,
    );
  const updated = getKnowledgeDoc(sqlite, id);
  if (!updated) throw new Error(`更新知识库文档失败: ${id}`);
  return updated;
}

export function deleteKnowledgeDoc(sqlite: DatabaseSync, id: string): boolean {
  const res = sqlite.prepare("DELETE FROM knowledge_docs WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

export function searchKnowledgeDocs(
  sqlite: DatabaseSync,
  workspaceId: string,
  query: string,
): Array<{ doc: KnowledgeDocDto; snippets: string[] }> {
  const docs = listKnowledgeDocs(sqlite, workspaceId);
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (terms.length === 0) {
    return docs.slice(0, 8).map((doc) => ({
      doc,
      snippets: [doc.content.slice(0, 400)],
    }));
  }

  const hits: Array<{ doc: KnowledgeDocDto; snippets: string[]; score: number }> = [];
  for (const doc of docs) {
    const titleLow = doc.title.toLowerCase();
    const contentLow = doc.content.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (titleLow.includes(term)) score += 3;
      if (contentLow.includes(term)) score += 1;
    }
    if (score === 0) continue;
    const paras = doc.content
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    const matchedParas = paras
      .filter((p) => terms.some((t) => p.toLowerCase().includes(t)))
      .slice(0, 3);
    hits.push({
      doc,
      snippets: matchedParas.length > 0 ? matchedParas : [doc.content.slice(0, 400)],
      score,
    });
  }

  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ doc, snippets }) => ({ doc, snippets }));
}

export function listScheduledTasks(sqlite: DatabaseSync, workspaceId?: string): ScheduledTaskDto[] {
  const rows = workspaceId
    ? (sqlite
        .prepare("SELECT * FROM scheduled_tasks WHERE workspace_id = ? ORDER BY updated_at DESC")
        .all(workspaceId) as unknown as TaskRow[])
    : (sqlite
        .prepare("SELECT * FROM scheduled_tasks ORDER BY updated_at DESC")
        .all() as unknown as TaskRow[]);
  return rows.map(toTask);
}

export function getScheduledTask(sqlite: DatabaseSync, id: string): ScheduledTaskDto | null {
  const row = sqlite.prepare("SELECT * FROM scheduled_tasks WHERE id = ?").get(id) as unknown as
    | TaskRow
    | undefined;
  return row ? toTask(row) : null;
}

export function createScheduledTask(
  sqlite: DatabaseSync,
  input: {
    id: string;
    workspaceId: string;
    name: string;
    prompt: string;
    intervalMinutes: number;
    enabled?: boolean;
  },
): ScheduledTaskDto {
  const now = Date.now();
  const enabled = input.enabled ?? true;
  const nextRunAt = enabled ? now + input.intervalMinutes * 60_000 : null;
  sqlite
    .prepare(
      `INSERT INTO scheduled_tasks (
        id, workspace_id, name, prompt, interval_minutes, enabled, next_run_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.workspaceId,
      input.name,
      input.prompt,
      input.intervalMinutes,
      enabled ? 1 : 0,
      nextRunAt,
      now,
      now,
    );
  const created = getScheduledTask(sqlite, input.id);
  if (!created) throw new Error(`创建定时任务失败: ${input.id}`);
  return created;
}

export function updateScheduledTask(
  sqlite: DatabaseSync,
  id: string,
  patch: Partial<{
    name: string;
    prompt: string;
    intervalMinutes: number;
    enabled: boolean;
    lastRunAt: number | null;
    nextRunAt: number | null;
    lastRunId: string | null;
    lastStatus: string | null;
    lastSummary: string | null;
  }>,
): ScheduledTaskDto {
  const current = getScheduledTask(sqlite, id);
  if (!current) throw new Error(`找不到定时任务: ${id}`);
  const now = Date.now();
  const nextEnabled = patch.enabled ?? current.enabled;
  const nextInterval = patch.intervalMinutes ?? current.intervalMinutes;
  const computedNextRunAt =
    patch.nextRunAt !== undefined
      ? patch.nextRunAt
      : nextEnabled
        ? (current.nextRunAt ?? now + nextInterval * 60_000)
        : null;

  sqlite
    .prepare(
      `UPDATE scheduled_tasks
       SET name = ?, prompt = ?, interval_minutes = ?, enabled = ?,
           last_run_at = ?, next_run_at = ?, last_run_id = ?,
           last_status = ?, last_summary = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.name ?? current.name,
      patch.prompt ?? current.prompt,
      nextInterval,
      nextEnabled ? 1 : 0,
      patch.lastRunAt !== undefined ? patch.lastRunAt : current.lastRunAt,
      computedNextRunAt,
      patch.lastRunId !== undefined ? patch.lastRunId : current.lastRunId,
      patch.lastStatus !== undefined ? patch.lastStatus : current.lastStatus,
      patch.lastSummary !== undefined ? patch.lastSummary : current.lastSummary,
      now,
      id,
    );
  const updated = getScheduledTask(sqlite, id);
  if (!updated) throw new Error(`更新定时任务失败: ${id}`);
  return updated;
}

export function deleteScheduledTask(sqlite: DatabaseSync, id: string): boolean {
  const res = sqlite.prepare("DELETE FROM scheduled_tasks WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

export function listDueScheduledTasks(sqlite: DatabaseSync, now = Date.now()): ScheduledTaskDto[] {
  const rows = sqlite
    .prepare(
      `SELECT * FROM scheduled_tasks
       WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
       ORDER BY next_run_at ASC`,
    )
    .all(now) as unknown as TaskRow[];
  return rows.map(toTask);
}
