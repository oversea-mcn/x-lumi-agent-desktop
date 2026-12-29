/**
 * 全局后台上传管理器:
 * - 独立于页面与弹窗生命周期,切页或关闭弹窗后大视频仍持续上传;
 * - 3 路全局并发池,按工作区隔离 takenNames 防同批撞名;
 * - 失败任务保留在队列中,点击重试直接走 uploads.ts 的分片断点续传;
 * - 上传完成广播给订阅者(资产库实时插入新素材)。
 */
import { useSyncExternalStore } from "react";
import type { AssetInfo, AssetKind, Caller } from "./api";
import {
  classifyFileKind,
  clearMultipartCheckpoints,
  isUploadAborted,
  OSS_PARALLEL,
  uploadWorkspaceFile,
} from "./uploads";

export type BackgroundUploadStatus = "pending" | "uploading" | "done" | "error";

export interface BackgroundUploadJob {
  id: string;
  workspaceId: string;
  file: File;
  name: string;
  tags: string[];
  kind: AssetKind;
  size: number;
  status: BackgroundUploadStatus;
  progress: number;
  stage?: string;
  error?: string;
  asset?: AssetInfo;
}

export interface EnqueueUploadEntry {
  file: File;
  name?: string;
  tags?: string[];
}

interface InternalJob extends BackgroundUploadJob {
  caller: Caller;
  onToast?: (msg: string) => void;
}

type AssetCreatedListener = (workspaceId: string, asset: AssetInfo) => void;

let seq = 0;
let jobs: InternalJob[] = [];
let snapshot: BackgroundUploadJob[] = [];
let activeCount = 0;
let autoClearTimer: ReturnType<typeof setTimeout> | null = null;

const controllers = new Map<string, AbortController>();
const takenByWorkspace = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
const assetCreatedListeners = new Set<AssetCreatedListener>();

function getTakenSet(workspaceId: string): Set<string> {
  let set = takenByWorkspace.get(workspaceId);
  if (!set) {
    set = new Set<string>();
    takenByWorkspace.set(workspaceId, set);
  }
  return set;
}

function emit(): void {
  snapshot = jobs.map(({ caller: _caller, onToast: _onToast, ...pub }) => pub);
  for (const l of listeners) l();
}

function scheduleAutoClearIfAllDone(): void {
  if (autoClearTimer) {
    clearTimeout(autoClearTimer);
    autoClearTimer = null;
  }
  if (jobs.length === 0) return;
  const allDone = jobs.every((j) => j.status === "done");
  if (!allDone) return;
  autoClearTimer = setTimeout(() => {
    autoClearTimer = null;
    if (jobs.every((j) => j.status === "done")) {
      jobs = [];
      takenByWorkspace.clear();
      emit();
    }
  }, 2600);
}

function patchJob(id: string, patch: Partial<BackgroundUploadJob>): void {
  let changed = false;
  jobs = jobs.map((j) => {
    if (j.id !== id) return j;
    changed = true;
    return { ...j, ...patch };
  });
  if (changed) emit();
}

function pumpQueue(): void {
  while (activeCount < OSS_PARALLEL) {
    const next = jobs.find((j) => j.status === "pending");
    if (!next) break;
    activeCount += 1;
    void runJob(next.id);
  }
}

async function runJob(id: string): Promise<void> {
  const job = jobs.find((j) => j.id === id);
  if (job?.status !== "pending") {
    activeCount = Math.max(0, activeCount - 1);
    return;
  }

  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  patchJob(id, { status: "uploading", progress: 0, stage: "准备上传", error: undefined });

  try {
    const created = await uploadWorkspaceFile({
      caller: job.caller,
      workspaceId: job.workspaceId,
      file: job.file,
      name: job.name,
      tags: job.tags,
      takenNames: getTakenSet(job.workspaceId),
      signal: ctrl.signal,
      onProgress: (pct) => {
        if (ctrl.signal.aborted) return;
        patchJob(id, { progress: pct });
      },
      onStage: (stage) => {
        if (ctrl.signal.aborted) return;
        patchJob(id, { stage });
      },
    });
    if (ctrl.signal.aborted) return;
    patchJob(id, {
      status: "done",
      progress: 100,
      name: created.name,
      stage: "已入库",
      asset: created,
      error: undefined,
    });
    for (const listener of assetCreatedListeners) {
      listener(job.workspaceId, created);
    }
    job.onToast?.(`已上传「${created.name}」`);
  } catch (err) {
    if (ctrl.signal.aborted || isUploadAborted(err)) return;
    const msg = err instanceof Error ? err.message : "上传失败";
    patchJob(id, { status: "error", stage: "上传失败", error: msg });
    job.onToast?.(`${job.name}：${msg}`);
  } finally {
    if (controllers.get(id) === ctrl) {
      controllers.delete(id);
    }
    activeCount = Math.max(0, activeCount - 1);
    pumpQueue();
    scheduleAutoClearIfAllDone();
  }
}

export function enqueueBackgroundUploads(opts: {
  caller: Caller;
  workspaceId: string;
  entries: EnqueueUploadEntry[];
  onToast?: (msg: string) => void;
}): { accepted: number; skipped: string[] } {
  if (autoClearTimer) {
    clearTimeout(autoClearTimer);
    autoClearTimer = null;
  }
  const added: InternalJob[] = [];
  const skipped: string[] = [];

  for (const entry of opts.entries) {
    const kind = classifyFileKind(entry.file);
    if (!kind) {
      skipped.push(entry.file.name || "未知文件");
      continue;
    }
    added.push({
      id: `bg_up_${++seq}_${Date.now()}`,
      workspaceId: opts.workspaceId,
      file: entry.file,
      name: entry.name?.trim() || entry.file.name || "文件",
      tags: entry.tags ?? [],
      kind,
      size: entry.file.size,
      status: "pending",
      progress: 0,
      stage: "排队中",
      caller: opts.caller,
      onToast: opts.onToast,
    });
  }

  if (added.length > 0) {
    jobs = [...added, ...jobs];
    emit();
    pumpQueue();
  }
  return { accepted: added.length, skipped };
}

export function retryBackgroundUpload(id: string): void {
  const target = jobs.find((j) => j.id === id);
  if (target?.status !== "error") return;
  if (autoClearTimer) {
    clearTimeout(autoClearTimer);
    autoClearTimer = null;
  }
  patchJob(id, { status: "pending", stage: "排队续传", error: undefined });
  pumpQueue();
}

export function cancelBackgroundUpload(id: string): void {
  const ctrl = controllers.get(id);
  if (ctrl) {
    ctrl.abort();
    controllers.delete(id);
  }
  jobs = jobs.filter((j) => j.id !== id);
  emit();
  pumpQueue();
  scheduleAutoClearIfAllDone();
}

export function clearFinishedBackgroundUploads(): void {
  if (autoClearTimer) {
    clearTimeout(autoClearTimer);
    autoClearTimer = null;
  }
  jobs = jobs.filter((j) => j.status === "pending" || j.status === "uploading");
  if (jobs.length === 0) takenByWorkspace.clear();
  emit();
}

/** 退出登录 / 切换账号时彻底中止并清空所有后台上传任务与分片断点,防止跨账号残留。 */
export function resetBackgroundUploads(): void {
  if (autoClearTimer) {
    clearTimeout(autoClearTimer);
    autoClearTimer = null;
  }
  for (const ctrl of controllers.values()) ctrl.abort();
  controllers.clear();
  jobs = [];
  activeCount = 0;
  takenByWorkspace.clear();
  clearMultipartCheckpoints();
  emit();
}

export function subscribeBackgroundAssetCreated(listener: AssetCreatedListener): () => void {
  assetCreatedListeners.add(listener);
  return () => {
    assetCreatedListeners.delete(listener);
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): BackgroundUploadJob[] {
  return snapshot;
}

export function useBackgroundUploads(): BackgroundUploadJob[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
