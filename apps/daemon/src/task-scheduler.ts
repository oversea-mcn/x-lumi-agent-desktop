import type { DatabaseSync } from "node:sqlite";
import {
  createLocalNotification,
  createLocalTaskRun,
  createSession,
  getAppSetting,
  getLocalTask,
  getLocalTaskRun,
  getWorkspace,
  type LocalTaskRecord,
  type LocalTaskRunRecord,
  listApprovalsByRun,
  listDueLocalTasks,
  listSessions,
  recoverStaleLocalTaskRuns,
  updateLocalTask,
  updateLocalTaskRun,
} from "@lumi-desktop/db";
import { type EngineKind, makeId } from "@lumi-desktop/shared";
import {
  computeNextRunTimestamps,
  formatLocalScheduleLabel,
  type LocalTaskSchedule,
  parseNaturalScheduleText,
} from "./local-schedule.ts";
import type { RunManager } from "./run-manager.ts";

export function parseStoredSchedule(rec: LocalTaskRecord): LocalTaskSchedule | null {
  if (rec.scheduleJson) {
    try {
      const parsed = JSON.parse(rec.scheduleJson) as LocalTaskSchedule;
      if (parsed && typeof parsed === "object" && typeof parsed.kind === "string") {
        return parsed;
      }
    } catch {
      // 回退到旧版 intervalMinutes
    }
  }
  if (rec.intervalMinutes > 0) {
    return { kind: "interval", everySec: rec.intervalMinutes * 60 };
  }
  return null;
}

export function resolveScheduleInput(input: {
  schedule?: LocalTaskSchedule | null;
  scheduleText?: string | null;
  timezone?: string;
}): LocalTaskSchedule | null {
  if (input.schedule) {
    if (input.schedule.kind === "cron" && !input.schedule.timezone && input.timezone) {
      return { ...input.schedule, timezone: input.timezone };
    }
    return input.schedule;
  }
  if (input.scheduleText?.trim()) {
    return parseNaturalScheduleText(input.scheduleText, input.timezone || "Asia/Shanghai");
  }
  return null;
}

export function deriveIntervalMinutes(schedule: LocalTaskSchedule | null): number {
  if (!schedule) return 0;
  if (schedule.kind === "interval") {
    return Math.max(1, Math.round(schedule.everySec / 60));
  }
  if (schedule.kind === "cron") return 1440;
  return 0;
}

function isoOrNull(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function toTaskItemDto(rec: LocalTaskRecord, isCurrentlyRunning = false) {
  const schedule = parseStoredSchedule(rec);
  let deliveryPolicy: { mode: string; channels: string[] } = {
    mode: "always",
    channels: ["in_app"],
  };
  if (rec.deliveryPolicyJson) {
    try {
      const parsed = JSON.parse(rec.deliveryPolicyJson) as {
        mode?: string;
        channels?: string[];
      };
      if (Array.isArray(parsed.channels) && parsed.channels.length > 0) {
        deliveryPolicy = {
          mode: parsed.mode ?? "always",
          channels: parsed.channels,
        };
      }
    } catch {
      // 保留默认本地站内通知
    }
  }

  const effectiveStatus = isCurrentlyRunning ? "running" : rec.status;
  const lastRunStatus =
    rec.lastStatus === "succeeded" ||
    rec.lastStatus === "completed" ||
    rec.lastStatus === "failed" ||
    rec.lastStatus === "running" ||
    rec.lastStatus === "skipped" ||
    rec.lastStatus === "canceled"
      ? rec.lastStatus === "completed"
        ? "succeeded"
        : rec.lastStatus
      : null;

  return {
    id: rec.id,
    tenantId: "local",
    workspaceId: rec.workspaceId,
    conversationId: rec.conversationId,
    parentId: null,
    templateId: null,
    templateParams: null,
    title: rec.name,
    origin: "user" as const,
    status: effectiveStatus,
    version: 1,
    spec: {
      kind: "agent" as const,
      prompt: rec.prompt,
    },
    schedule: schedule
      ? { ...schedule, label: schedule.label ?? formatLocalScheduleLabel(schedule) }
      : null,
    nextRunAt: isoOrNull(rec.nextRunAt),
    policy: {
      maxRetries: 0,
      retryBackoffSec: 60,
      recurringOnFailure: "reschedule" as const,
      maxConsecutiveFailures: 5,
      misfireMode: "fire_once" as const,
      misfireGraceSec: 600,
    },
    sessionMode: rec.sessionMode === "shared" ? ("thread" as const) : ("isolated" as const),
    overlapPolicy: rec.overlapPolicy === "allow" ? ("queue" as const) : ("skip" as const),
    deliveryPolicy,
    engineKind: (rec.engineKind as EngineKind | null) ?? null,
    modelId: rec.modelId ?? null,
    checkpoint: rec.lastSummary
      ? {
          summary: rec.lastSummary,
          updatedAt: isoOrNull(rec.lastRunAt ?? rec.updatedAt) ?? new Date().toISOString(),
        }
      : null,
    lastRunId: rec.lastRunId,
    lastRunStatus,
    lastRunAt: isoOrNull(rec.lastRunAt),
    disabledTools: [] as string[],
    subscriptions: [] as string[],
    note: {
      nextSeq: 1,
      entries: [],
      state: isCurrentlyRunning && rec.lastRunId ? { activeRunId: rec.lastRunId } : {},
    },
    waitReason: null,
    waitTimeoutAt: null,
    error: rec.lastError,
    createdAt: new Date(rec.createdAt).toISOString(),
    updatedAt: new Date(rec.updatedAt).toISOString(),
    finishedAt: isoOrNull(rec.finishedAt),
  };
}

export function toTaskRunItemDto(run: LocalTaskRunRecord, sqlite?: DatabaseSync) {
  let artifacts: {
    approvalIds: string[];
    pendingApprovalCount: number;
  } | null = null;
  if (sqlite && run.agentRunId) {
    const aprs = listApprovalsByRun(sqlite, run.agentRunId);
    if (aprs.length > 0) {
      artifacts = {
        approvalIds: aprs.map((a) => a.id),
        pendingApprovalCount: aprs.filter((a) => a.status === "pending").length,
      };
    }
  }
  return {
    id: run.id,
    tenantId: "local",
    workspaceId: run.workspaceId,
    taskId: run.taskId,
    triggerSource: run.triggerSource === "schedule" ? "cron" : run.triggerSource,
    scheduledFor: isoOrNull(run.scheduledFor),
    status: run.status,
    conversationId: run.sessionId,
    agentRunId: run.agentRunId,
    zeroToken: false,
    summary: run.summary,
    artifacts,
    durationMs: run.durationMs,
    error: run.error,
    startedAt: new Date(run.startedAt).toISOString(),
    finishedAt: isoOrNull(run.finishedAt),
    createdAt: new Date(run.createdAt).toISOString(),
    updatedAt: new Date(run.updatedAt).toISOString(),
  };
}

export class LocalTaskScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly runningTasks = new Map<string, string>();

  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly runManager: RunManager,
  ) {
    recoverStaleLocalTaskRuns(this.sqlite);
  }

  isRunning(taskId: string): boolean {
    return this.runningTasks.has(taskId);
  }

  async cancelRunningTask(taskId: string): Promise<boolean> {
    const activeRunId = this.runningTasks.get(taskId);
    if (!activeRunId) return false;
    this.runningTasks.delete(taskId);
    return this.runManager.cancel(activeRunId);
  }

  start(pollIntervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick();
    }, pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  tick(): void {
    const due = listDueLocalTasks(this.sqlite, Date.now());
    for (const task of due) {
      if (this.runningTasks.has(task.id)) continue;
      this.triggerTaskDetailed(task.id, "cron");
    }
  }

  /** 兼容旧版 `/api/tasks/:id/run` 返回形态。 */
  triggerTask(taskId: string): { runId: string; sessionId: string } {
    const res = this.triggerTaskDetailed(taskId, "manual");
    if (!res.executed || !res.run?.agentRunId || !res.run.sessionId) {
      throw new Error(
        res.reason === "overlap_skipped" ? "该任务正在执行中，请稍候" : "无法触发该任务",
      );
    }
    return { runId: res.run.agentRunId, sessionId: res.run.sessionId };
  }

  triggerTaskDetailed(
    taskId: string,
    triggerSource: "cron" | "schedule" | "manual" | "retry",
  ): {
    executed: boolean;
    reason: string | null;
    task: LocalTaskRecord | null;
    run: LocalTaskRunRecord | null;
  } {
    const task = getLocalTask(this.sqlite, taskId);
    if (!task) {
      return { executed: false, reason: "not_found", task: null, run: null };
    }
    if (this.runningTasks.has(task.id)) {
      return { executed: false, reason: "overlap_skipped", task, run: null };
    }

    const now = Date.now();
    const p2 = (n: number) => String(n).padStart(2, "0");
    const dt = new Date(now);
    const stamp = `${p2(dt.getMonth() + 1)}/${p2(dt.getDate())} ${p2(dt.getHours())}:${p2(dt.getMinutes())}`;

    const ws = getWorkspace(this.sqlite, task.workspaceId);
    const defaultRuntime = getAppSetting<{ engineKind?: EngineKind; modelId?: string | null }>(
      this.sqlite,
      "default_runtime",
    );
    const resolvedEngine: EngineKind =
      (task.engineKind as EngineKind | null) ??
      defaultRuntime?.engineKind ??
      ws?.defaultEngine ??
      "pi";
    const resolvedModelId: string | null =
      task.modelId ??
      (defaultRuntime?.engineKind === resolvedEngine ? (defaultRuntime.modelId ?? null) : null);

    let targetSessionId: string;
    if (task.sessionMode === "shared") {
      const existingSessions = listSessions(this.sqlite, task.workspaceId);
      const existing = existingSessions.find(
        (s) => s.id === task.conversationId || s.title === `定时任务 · ${task.name}`,
      );
      if (existing) {
        targetSessionId = existing.id;
      } else {
        const created = createSession(this.sqlite, {
          id: makeId("ses"),
          workspaceId: task.workspaceId,
          title: `定时任务 · ${task.name}`,
          engineKind: resolvedEngine,
          kind: "task",
        });
        targetSessionId = created.id;
      }
    } else {
      const created = createSession(this.sqlite, {
        id: makeId("ses"),
        workspaceId: task.workspaceId,
        title: `定时 · ${task.name} (${stamp})`,
        engineKind: resolvedEngine,
        kind: "task",
      });
      targetSessionId = created.id;
    }

    const taskRunId = makeId("trun");
    const schedule = parseStoredSchedule(task);

    const { runId: agentRunId } = this.runManager.startTurn({
      sessionId: targetSessionId,
      prompt: task.prompt,
      engineOverride: resolvedEngine,
      ...(resolvedEngine === "pi" && resolvedModelId && ws
        ? { modelOverride: { ...ws.defaultModel, modelId: resolvedModelId } }
        : {}),
      ...(resolvedEngine !== "pi" && resolvedModelId ? { externalModelId: resolvedModelId } : {}),
      isTaskRun: true,
      onSettled: (res) => {
        this.runningTasks.delete(task.id);
        const settledAt = Date.now();
        const durationMs = Math.max(0, settledAt - now);
        const isNoAction =
          res.status === "completed" && (res.assistantText || "").includes("[[NO_ACTION]]");
        const runStatus = isNoAction
          ? "skipped"
          : res.status === "completed"
            ? "succeeded"
            : res.status === "cancelled"
              ? "canceled"
              : "failed";
        const summaryText = (res.assistantText || "").trim().slice(0, 400) || null;
        const errText = runStatus === "failed" ? res.errorMessage || "任务执行失败" : null;

        updateLocalTaskRun(this.sqlite, taskRunId, {
          status: runStatus,
          summary: summaryText,
          error: errText,
          durationMs,
          finishedAt: settledAt,
        });

        // 写入本地通知（遵循 deliveryPolicy：action_needed 时静默跳过 [[NO_ACTION]]）
        let deliveryMode = "always";
        try {
          if (task.deliveryPolicyJson) {
            const parsed = JSON.parse(task.deliveryPolicyJson) as { mode?: string };
            if (parsed.mode) deliveryMode = parsed.mode;
          }
        } catch {
          // 忽略格式错误
        }
        const pendingApprovals = listApprovalsByRun(this.sqlite, agentRunId).filter(
          (a) => a.status === "pending",
        ).length;
        const shouldNotify =
          deliveryMode !== "never" &&
          runStatus !== "canceled" &&
          (deliveryMode === "always" ||
            runStatus === "failed" ||
            pendingApprovals > 0 ||
            (deliveryMode === "action_needed" && runStatus !== "skipped"));
        if (shouldNotify) {
          createLocalNotification(this.sqlite, {
            id: makeId("lntf"),
            workspaceId: task.workspaceId,
            taskId: task.id,
            sessionId: targetSessionId,
            level: runStatus === "failed" ? "error" : pendingApprovals > 0 ? "warn" : "success",
            title:
              runStatus === "failed"
                ? `定时任务失败：${task.name}`
                : pendingApprovals > 0
                  ? `定时任务待确认：${task.name}`
                  : `定时任务已完成：${task.name}`,
            body: (errText ?? summaryText ?? "").slice(0, 200),
          });
        }

        const latest = getLocalTask(this.sqlite, task.id);
        if (!latest) return;
        const latestSchedule = parseStoredSchedule(latest);
        const isRecurring =
          latestSchedule !== null &&
          (latestSchedule.kind === "cron" || latestSchedule.kind === "interval");

        let nextStatus = latest.status;
        let nextRunAt: number | null = latest.nextRunAt;
        let finishedAt: number | null = latest.finishedAt;

        if (latest.status === "canceled" || latest.status === "paused") {
          nextRunAt = null;
        } else if (isRecurring && latest.enabled) {
          nextStatus = "pending";
          const nexts = computeNextRunTimestamps(latestSchedule, settledAt, 1);
          nextRunAt = nexts[0] ?? null;
        } else {
          // 单次任务终态
          nextStatus =
            runStatus === "succeeded"
              ? "completed"
              : runStatus === "canceled"
                ? "canceled"
                : "failed";
          nextRunAt = null;
          finishedAt = settledAt;
        }

        updateLocalTask(this.sqlite, task.id, {
          status: nextStatus,
          lastStatus: runStatus,
          lastSummary: summaryText ?? (errText ? errText.slice(0, 300) : null),
          lastError: errText,
          nextRunAt,
          finishedAt,
        });
      },
    });
    this.runningTasks.set(task.id, agentRunId);

    const createdRun = createLocalTaskRun(this.sqlite, {
      id: taskRunId,
      taskId: task.id,
      workspaceId: task.workspaceId,
      triggerSource: triggerSource === "schedule" ? "cron" : triggerSource,
      scheduledFor:
        triggerSource === "cron" || triggerSource === "schedule" ? task.nextRunAt : null,
      status: "running",
      sessionId: targetSessionId,
      agentRunId,
      startedAt: now,
    });

    const isRecurring =
      schedule !== null && (schedule.kind === "cron" || schedule.kind === "interval");
    const provisionalNext =
      isRecurring && task.enabled ? (computeNextRunTimestamps(schedule, now, 1)[0] ?? null) : null;

    const updatedTask = updateLocalTask(this.sqlite, task.id, {
      status: "running",
      conversationId: targetSessionId,
      lastRunAt: now,
      lastRunId: taskRunId,
      lastStatus: "running",
      lastError: null,
      nextRunAt: provisionalNext,
    });

    return {
      executed: true,
      reason: null,
      task: updatedTask,
      run: createdRun,
    };
  }

  retryTaskRun(runId: string) {
    const run = getLocalTaskRun(this.sqlite, runId);
    if (!run) {
      return { executed: false, reason: "not_found", task: null, run: null };
    }
    return this.triggerTaskDetailed(run.taskId, "retry");
  }
}
