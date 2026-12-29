import type { DatabaseSync } from "node:sqlite";
import {
  createLocalTaskRun,
  createSession,
  getLocalTask,
  getLocalTaskRun,
  type LocalTaskRecord,
  type LocalTaskRunRecord,
  listDueLocalTasks,
  listSessions,
  recoverStaleLocalTaskRuns,
  updateLocalTask,
  updateLocalTaskRun,
} from "@lumi-desktop/db";
import { makeId } from "@lumi-desktop/shared";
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

export function toTaskRunItemDto(run: LocalTaskRunRecord) {
  return {
    id: run.id,
    tenantId: "local",
    workspaceId: run.workspaceId,
    taskId: run.taskId,
    triggerSource: run.triggerSource,
    scheduledFor: isoOrNull(run.scheduledFor),
    status: run.status,
    conversationId: run.sessionId,
    agentRunId: run.agentRunId,
    zeroToken: false,
    summary: run.summary,
    artifacts: null,
    durationMs: run.durationMs,
    error: run.error,
    startedAt: new Date(run.startedAt).toISOString(),
    finishedAt: isoOrNull(run.finishedAt),
    createdAt: new Date(run.createdAt).toISOString(),
    updatedAt: new Date(run.updatedAt).toISOString(),
  };
}

/**
 * 100% 本地定时任务调度器（常驻 Daemon 后台，默认每 15 秒扫描一次到期任务）：
 * - 全量数据存本机 SQLite（`scheduled_tasks` + `scheduled_task_runs`），不依赖任何云端任务接口；
 * - 支持 cron / interval / once 与中文自然语言调度；
 * - 到期或手动触发时，在本地工作区拉起当前配置的本机 Agent 引擎（Pi / Claude Code / Codex / Antigravity）执行；
 * - 遵守安全铁律：绝不自动重试外发，任务中触发外发仍强制人工签核。
 */
export class LocalTaskScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly runningTasks = new Set<string>();

  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly runManager: RunManager,
  ) {
    recoverStaleLocalTaskRuns(this.sqlite);
  }

  isRunning(taskId: string): boolean {
    return this.runningTasks.has(taskId);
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
      this.triggerTaskDetailed(task.id, "schedule");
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
    triggerSource: "schedule" | "manual" | "retry",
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
        });
        targetSessionId = created.id;
      }
    } else {
      const created = createSession(this.sqlite, {
        id: makeId("ses"),
        workspaceId: task.workspaceId,
        title: `定时 · ${task.name} (${stamp})`,
      });
      targetSessionId = created.id;
    }

    const taskRunId = makeId("trun");
    const schedule = parseStoredSchedule(task);
    this.runningTasks.add(task.id);

    const { runId: agentRunId } = this.runManager.startTurn({
      sessionId: targetSessionId,
      prompt: task.prompt,
      onSettled: (res) => {
        this.runningTasks.delete(task.id);
        const settledAt = Date.now();
        const durationMs = Math.max(0, settledAt - now);
        const runStatus =
          res.status === "completed"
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

    const createdRun = createLocalTaskRun(this.sqlite, {
      id: taskRunId,
      taskId: task.id,
      workspaceId: task.workspaceId,
      triggerSource,
      scheduledFor: triggerSource === "schedule" ? task.nextRunAt : null,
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
