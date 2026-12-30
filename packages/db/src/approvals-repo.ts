import type { DatabaseSync } from "node:sqlite";
import { type ApprovalEvent, type ApprovalStatus, transition } from "@lumi-desktop/approvals";

export interface ApprovalRecord {
  id: string;
  workspaceId: string;
  sessionId: string;
  runId: string | null;
  kind: string;
  status: ApprovalStatus;
  version: number;
  idempotencyKey: string;
  summary: string;
  frozenPayload: unknown;
  result: unknown | null;
  errorMessage: string | null;
  signedBy: string | null;
  signedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export class OptimisticLockError extends Error {
  constructor(id: string) {
    super(`签核卡 ${id} 已被其他操作更新，请刷新后重试`);
  }
}

interface ApprovalRow {
  id: string;
  workspace_id: string;
  session_id: string;
  run_id: string | null;
  kind: string;
  status: string;
  version: number;
  idempotency_key: string;
  summary: string;
  frozen_payload_json: string;
  result_json: string | null;
  error_message: string | null;
  signed_by: string | null;
  signed_at: number | null;
  created_at: number;
  updated_at: number;
}

function toRecord(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sessionId: row.session_id,
    runId: row.run_id,
    kind: row.kind,
    status: row.status as ApprovalStatus,
    version: row.version,
    idempotencyKey: row.idempotency_key,
    summary: row.summary,
    frozenPayload: JSON.parse(row.frozen_payload_json),
    result: row.result_json ? JSON.parse(row.result_json) : null,
    errorMessage: row.error_message,
    signedBy: row.signed_by,
    signedAt: row.signed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listApprovals(sqlite: DatabaseSync, workspaceId?: string): ApprovalRecord[] {
  const rows = workspaceId
    ? (sqlite
        .prepare("SELECT * FROM approvals WHERE workspace_id = ? ORDER BY created_at DESC")
        .all(workspaceId) as unknown as ApprovalRow[])
    : (sqlite
        .prepare("SELECT * FROM approvals ORDER BY created_at DESC")
        .all() as unknown as ApprovalRow[]);
  return rows.map(toRecord);
}

export function getApproval(sqlite: DatabaseSync, id: string): ApprovalRecord | null {
  const row = sqlite.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as unknown as
    | ApprovalRow
    | undefined;
  return row ? toRecord(row) : null;
}

export function listPendingApprovalsByRun(
  sqlite: DatabaseSync,
  runId: string,
  kind?: string,
): ApprovalRecord[] {
  const rows = kind
    ? (sqlite
        .prepare(
          "SELECT * FROM approvals WHERE run_id = ? AND kind = ? AND status = 'pending' ORDER BY created_at DESC",
        )
        .all(runId, kind) as unknown as ApprovalRow[])
    : (sqlite
        .prepare(
          "SELECT * FROM approvals WHERE run_id = ? AND status = 'pending' ORDER BY created_at DESC",
        )
        .all(runId) as unknown as ApprovalRow[]);
  return rows.map(toRecord);
}

export function listApprovalsByRun(sqlite: DatabaseSync, runId: string): ApprovalRecord[] {
  const rows = sqlite
    .prepare("SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at DESC")
    .all(runId) as unknown as ApprovalRow[];
  return rows.map(toRecord);
}

export function createApproval(
  sqlite: DatabaseSync,
  input: {
    id: string;
    workspaceId: string;
    sessionId: string;
    runId?: string | null;
    kind: string;
    idempotencyKey: string;
    summary: string;
    frozenPayload: unknown;
  },
): ApprovalRecord {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO approvals (
        id, workspace_id, session_id, run_id, kind, status, version,
        idempotency_key, summary, frozen_payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.workspaceId,
      input.sessionId,
      input.runId ?? null,
      input.kind,
      input.idempotencyKey,
      input.summary,
      JSON.stringify(input.frozenPayload),
      now,
      now,
    );
  const created = getApproval(sqlite, input.id);
  if (!created) throw new Error(`创建签核卡失败: ${input.id}`);
  return created;
}

/** 乐观锁推进签核状态：所有状态迁移必须经过此函数。 */
export function transitionApproval(
  sqlite: DatabaseSync,
  input: {
    id: string;
    expectedVersion: number;
    event: ApprovalEvent;
    result?: unknown;
    errorMessage?: string | null;
  },
): ApprovalRecord {
  const current = getApproval(sqlite, input.id);
  if (!current) throw new Error(`找不到签核卡: ${input.id}`);
  if (current.version !== input.expectedVersion) {
    throw new OptimisticLockError(input.id);
  }
  const nextStatus = transition(current.status, input.event);
  const now = Date.now();
  const signedBy =
    input.event.type === "sign" || input.event.type === "retry" ? input.event.by : current.signedBy;
  const signedAt =
    input.event.type === "sign" || input.event.type === "retry" ? now : current.signedAt;
  const resultJson =
    input.result !== undefined
      ? JSON.stringify(input.result)
      : current.result !== null
        ? JSON.stringify(current.result)
        : null;
  const errorMessage = input.errorMessage !== undefined ? input.errorMessage : current.errorMessage;

  const res = sqlite
    .prepare(
      `UPDATE approvals
       SET status = ?, version = ?, signed_by = ?, signed_at = ?,
           result_json = ?, error_message = ?, updated_at = ?
       WHERE id = ? AND version = ?`,
    )
    .run(
      nextStatus,
      current.version + 1,
      signedBy,
      signedAt,
      resultJson,
      errorMessage,
      now,
      input.id,
      input.expectedVersion,
    );

  if (Number(res.changes) !== 1) {
    throw new OptimisticLockError(input.id);
  }

  const updated = getApproval(sqlite, input.id);
  if (!updated) throw new Error(`更新签核卡后读取失败: ${input.id}`);
  return updated;
}

/** 仅允许在 pending 态编辑签核卡冻结载荷（乐观锁防并发覆盖）。 */
export function updatePendingApproval(
  sqlite: DatabaseSync,
  input: {
    id: string;
    expectedVersion?: number;
    frozenPayload: unknown;
    summary?: string;
  },
): ApprovalRecord {
  const current = getApproval(sqlite, input.id);
  if (!current) throw new Error(`找不到签核卡: ${input.id}`);
  if (current.status !== "pending") {
    throw new Error(`签核卡当前状态为 ${current.status}，仅待审核状态可修改`);
  }
  const expectedVersion = input.expectedVersion ?? current.version;
  if (current.version !== expectedVersion) {
    throw new OptimisticLockError(input.id);
  }
  const now = Date.now();
  const nextSummary = input.summary?.trim() ? input.summary.trim() : current.summary;
  const res = sqlite
    .prepare(
      `UPDATE approvals
       SET version = ?, summary = ?, frozen_payload_json = ?, updated_at = ?
       WHERE id = ? AND version = ? AND status = 'pending'`,
    )
    .run(
      current.version + 1,
      nextSummary,
      JSON.stringify(input.frozenPayload),
      now,
      input.id,
      expectedVersion,
    );
  if (Number(res.changes) !== 1) {
    throw new OptimisticLockError(input.id);
  }
  const updated = getApproval(sqlite, input.id);
  if (!updated) throw new Error(`编辑签核卡后读取失败: ${input.id}`);
  return updated;
}

/** 回写签核卡的执行结果（如轮询云端最新链接/取消排期）或缓存已上传的媒体 URL。 */
export function patchApprovalRecord(
  sqlite: DatabaseSync,
  input: {
    id: string;
    frozenPayload?: unknown;
    result?: unknown;
    status?: ApprovalStatus;
    errorMessage?: string | null;
  },
): ApprovalRecord {
  const current = getApproval(sqlite, input.id);
  if (!current) throw new Error(`找不到签核卡: ${input.id}`);
  const now = Date.now();
  const payloadJson =
    input.frozenPayload !== undefined
      ? JSON.stringify(input.frozenPayload)
      : JSON.stringify(current.frozenPayload);
  const resultJson =
    input.result !== undefined
      ? JSON.stringify(input.result)
      : current.result !== null
        ? JSON.stringify(current.result)
        : null;
  const nextStatus = input.status ?? current.status;
  const nextErr = input.errorMessage !== undefined ? input.errorMessage : current.errorMessage;
  sqlite
    .prepare(
      `UPDATE approvals
       SET status = ?, frozen_payload_json = ?, result_json = ?, error_message = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(nextStatus, payloadJson, resultJson, nextErr, now, input.id);
  const updated = getApproval(sqlite, input.id);
  if (!updated) throw new Error(`更新签核卡记录失败: ${input.id}`);
  return updated;
}

/**
 * 守护进程重启或 Mac 休眠唤醒后的安全收尾：
 * 绝不自动重试 executing 中的外发单，统一标为 failed 并提示人工核对远端状态后决定是否重试。
 */
export function markInterruptedExecutionsFailed(sqlite: DatabaseSync): number {
  const stuck = sqlite
    .prepare("SELECT id, version FROM approvals WHERE status = 'executing'")
    .all() as unknown as Array<{ id: string; version: number }>;
  let count = 0;
  for (const row of stuck) {
    transitionApproval(sqlite, {
      id: row.id,
      expectedVersion: row.version,
      event: { type: "fail" },
      errorMessage: "应用重启或休眠中断了外发，为防重复发布已停止自动重试，请核对平台后再手动重试",
    });
    count++;
  }
  return count;
}
