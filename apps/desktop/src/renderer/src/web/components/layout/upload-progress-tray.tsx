import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  cancelBackgroundUpload,
  clearFinishedBackgroundUploads,
  retryBackgroundUpload,
  useBackgroundUploads,
} from "@/lib/upload-manager";
import { formatFileSize } from "@/lib/uploads";

/**
 * 全局悬浮上传进度条(挂在 App 顶层):
 * 切页或关闭上传弹窗后,大视频仍在后台继续上传,支持查看进度、单项取消与失败断点续传重试。
 */
export function UploadProgressTray() {
  const jobs = useBackgroundUploads();
  const [collapsed, setCollapsed] = useState(false);

  if (jobs.length === 0) return null;

  const activeCount = jobs.filter((j) => j.status === "uploading" || j.status === "pending").length;
  const doneCount = jobs.filter((j) => j.status === "done").length;
  const errorCount = jobs.filter((j) => j.status === "error").length;

  const totalPct =
    jobs.length > 0
      ? Math.round(
          jobs.reduce((acc, j) => acc + (j.status === "done" ? 100 : j.progress), 0) / jobs.length,
        )
      : 0;

  const title =
    activeCount > 0
      ? `正在上传 ${activeCount} 个文件 · ${totalPct}%`
      : errorCount > 0
        ? `上传完成 ${doneCount} 个 · ${errorCount} 个失败`
        : `${doneCount} 个文件已入库`;

  return (
    <aside
      aria-label="后台上传进度"
      className="fixed right-5 bottom-5 z-50 w-84 overflow-hidden rounded-xl border border-border bg-card shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
          {activeCount > 0 ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-tide" />
          ) : errorCount > 0 ? (
            <AlertCircle className="size-3.5 shrink-0 text-destructive" />
          ) : (
            <CheckCircle2 className="size-3.5 shrink-0 text-harbor" />
          )}
          <span className="truncate tabular-nums">{title}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            aria-label={collapsed ? "展开上传列表" : "折叠上传列表"}
            className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {collapsed ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </button>
          {activeCount === 0 && (
            <button
              type="button"
              onClick={clearFinishedBackgroundUploads}
              aria-label="关闭上传进度面板"
              className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="max-h-64 divide-y divide-border/50 overflow-y-auto">
          {jobs.map((job) => {
            const Icon = job.kind === "video" ? Film : job.kind === "image" ? ImageIcon : FileText;
            return (
              <div key={job.id} className="space-y-1 px-3 py-2">
                <div className="flex items-center gap-2 text-xs">
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span
                    className="min-w-0 flex-1 truncate font-medium text-foreground"
                    title={job.name}
                  >
                    {job.name}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                    {job.status === "done"
                      ? "100%"
                      : job.status === "error"
                        ? "失败"
                        : `${job.progress}%`}
                  </span>
                  {job.status === "error" && (
                    <button
                      type="button"
                      onClick={() => retryBackgroundUpload(job.id)}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-harbor hover:bg-muted"
                    >
                      <RefreshCw className="size-3" />
                      续传
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => cancelBackgroundUpload(job.id)}
                    aria-label={
                      job.status === "uploading" ? `取消上传 ${job.name}` : `移除 ${job.name}`
                    }
                    className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span
                    className={`truncate ${job.status === "error" ? "text-destructive" : ""}`}
                    title={job.error || job.stage}
                  >
                    {job.error || job.stage || formatFileSize(job.size)}
                  </span>
                  <span className="shrink-0 tabular-nums">{formatFileSize(job.size)}</span>
                </div>

                {job.status !== "done" && (
                  <div className="h-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full transition-[width] ${
                        job.status === "error" ? "bg-destructive" : "bg-tide"
                      }`}
                      style={{ width: `${job.progress}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
