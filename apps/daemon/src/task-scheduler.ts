import type { DatabaseSync } from "node:sqlite";
import {
  createSession,
  getScheduledTask,
  listDueScheduledTasks,
  listSessions,
  updateScheduledTask,
} from "@lumi-desktop/db";
import { makeId } from "@lumi-desktop/shared";
import type { RunManager } from "./run-manager.ts";

/**
 * 本地定时任务调度器（常驻 Daemon 后台，每 30 秒检查一次到期任务）：
 * 到期或手动触发时，在工作区下开回合运行任务指令，并更新上次执行状态与下次触发时间。
 * 遵守安全铁律：任务里如触发外发仍强制进签核卡，绝不跳过人签。
 */
export class LocalTaskScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly runningTasks = new Set<string>();

  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly runManager: RunManager,
  ) {}

  start(pollIntervalMs = 30_000): void {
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
    const due = listDueScheduledTasks(this.sqlite, Date.now());
    for (const task of due) {
      if (this.runningTasks.has(task.id)) continue;
      this.triggerTask(task.id);
    }
  }

  triggerTask(taskId: string): { runId: string; sessionId: string } {
    const task = getScheduledTask(this.sqlite, taskId);
    if (!task) throw new Error(`找不到定时任务: ${taskId}`);
    if (this.runningTasks.has(task.id)) {
      throw new Error("该任务正在执行中，请稍候");
    }

    // 复用工作区名为「定时任务执行记录」的会话，若无则自动创建
    const existingSessions = listSessions(this.sqlite, task.workspaceId);
    let targetSession = existingSessions.find((s) => s.title === `定时任务 · ${task.name}`);
    if (!targetSession) {
      targetSession = createSession(this.sqlite, {
        id: makeId("ses"),
        workspaceId: task.workspaceId,
        title: `定时任务 · ${task.name}`,
      });
    }

    const now = Date.now();
    this.runningTasks.add(task.id);

    const { runId } = this.runManager.startTurn({
      sessionId: targetSession.id,
      prompt: task.prompt,
      onSettled: (res) => {
        this.runningTasks.delete(task.id);
        const latest = getScheduledTask(this.sqlite, task.id);
        if (!latest) return;
        updateScheduledTask(this.sqlite, task.id, {
          lastStatus: res.status,
          lastSummary: (res.assistantText || res.errorMessage || "").slice(0, 300),
          nextRunAt: latest.enabled ? Date.now() + latest.intervalMinutes * 60_000 : null,
        });
      },
    });

    updateScheduledTask(this.sqlite, task.id, {
      lastRunAt: now,
      lastRunId: runId,
      lastStatus: "running",
      nextRunAt: task.enabled ? now + task.intervalMinutes * 60_000 : null,
    });

    return { runId, sessionId: targetSession.id };
  }
}
