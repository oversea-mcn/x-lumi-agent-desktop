import {
  AlertTriangle,
  Check,
  Clock,
  ExternalLink,
  FileText,
  Film,
  Image as ImageIcon,
  Link2,
  Loader2,
  RotateCcw,
  Tag,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCaller } from "@/components/chat/caller-context";
import { PlatformPublishOptions } from "@/components/chat/platform-publish-options";
import { PlatformIcon } from "@/components/platform-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  type ApprovalRecord,
  type ApprovalStatus,
  approvalsApi,
  type PublishPayload,
  type PublishTarget,
  type PublishTargetResult,
} from "@/lib/api";
import { composePublishText, countPlatformText, getPlatformTextLimit } from "@/lib/publish-text";
import { uploadWorkspaceFile } from "@/lib/uploads";

const PLATFORM_LABELS: Record<string, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  facebook: "Facebook",
  threads: "Threads",
  x: "X",
  pinterest: "Pinterest",
  linkedin: "LinkedIn",
};

function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform.toLowerCase()] ?? platform;
}

function statusBadge(status: ApprovalStatus, result: ApprovalRecord["result"]) {
  switch (status) {
    case "pending":
      return <Badge variant="warn">待审核</Badge>;
    case "approved":
    case "executing":
      return (
        <Badge variant="lumi" className="gap-1">
          <Loader2 className="size-3 animate-spin" />
          发布中
        </Badge>
      );
    case "succeeded": {
      const targetList = result?.targets ?? [];
      if (targetList.some((t) => t.status === "processing")) {
        return (
          <Badge variant="lumi" className="gap-1">
            <Loader2 className="size-3 animate-spin" />
            发布中
          </Badge>
        );
      }
      if (targetList.some((t) => t.status === "scheduled")) {
        return <Badge variant="ok">已排期</Badge>;
      }
      const hasFailed = targetList.some((t) => t.status === "failed" || t.status === "unconfirmed");
      if (hasFailed) {
        const hasOk = targetList.some((t) => t.status === "succeeded");
        return <Badge variant="err">{hasOk ? "部分失败" : "发布失败"}</Badge>;
      }
      return <Badge variant="ok">已发布</Badge>;
    }
    case "failed": {
      const hasSuccess = result?.targets?.some(
        (t) => t.status === "succeeded" || t.status === "scheduled",
      );
      return <Badge variant="err">{hasSuccess ? "部分失败" : "发布失败"}</Badge>;
    }
    case "rejected":
      return <Badge variant="muted">已打回</Badge>;
    case "withdrawn":
      return <Badge variant="muted">已撤回</Badge>;
  }
}

function targetResultBadge(res: PublishTargetResult) {
  switch (res.status) {
    case "succeeded":
      return <Badge variant="ok">已发布</Badge>;
    case "scheduled":
      return <Badge variant="ok">已排期</Badge>;
    case "processing":
      return (
        <Badge variant="lumi" className="gap-1">
          <Loader2 className="size-3 animate-spin" />
          处理中
        </Badge>
      );
    case "unconfirmed":
      return <Badge variant="warn">待核实</Badge>;
    case "failed":
      return <Badge variant="err">失败</Badge>;
    case "cancelled":
      return <Badge variant="muted">已取消排期</Badge>;
  }
}

function formatScheduleLabel(scheduleAt: string | null | undefined): string {
  if (!scheduleAt) return "审核后立即发布";
  const d = new Date(scheduleAt);
  if (Number.isNaN(d.getTime())) return scheduleAt;
  return `定时 · ${d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function isSafeHttpUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocalValue(localVal: string): string | null {
  if (!localVal.trim()) return null;
  const d = new Date(localVal);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export interface PublishApprovalCardAdapter {
  get: (approvalId: string, opts?: { refresh?: boolean }) => Promise<ApprovalRecord>;
  edit: (
    approvalId: string,
    payload: Partial<PublishPayload>,
    version?: number,
  ) => Promise<ApprovalRecord>;
  sign: (approvalId: string, version?: number) => Promise<ApprovalRecord>;
  reject: (approvalId: string, reason?: string, version?: number) => Promise<ApprovalRecord>;
  retry: (approvalId: string, version?: number) => Promise<ApprovalRecord>;
  cancelSchedule: (
    approvalId: string,
    opts?: { version?: number; connectionId?: string },
  ) => Promise<ApprovalRecord>;
  uploadCover?: (workspaceId: string, file: File) => Promise<{ url: string }>;
}

export function PublishApprovalCard({
  approvalId,
  initialRecord,
  adapter,
  fallbackTitle,
  hideSummary = false,
  generating = false,
  controlledOpen,
  onControlledOpenChange,
  onChange,
}: {
  approvalId: string;
  initialRecord?: ApprovalRecord;
  adapter?: PublishApprovalCardAdapter;
  fallbackTitle?: string;
  hideSummary?: boolean;
  generating?: boolean;
  controlledOpen?: boolean;
  onControlledOpenChange?: (open: boolean) => void;
  onChange?: (record: ApprovalRecord) => void;
}) {
  const caller = useCaller();
  const [approval, setApproval] = useState<ApprovalRecord | null>(initialRecord ?? null);
  const [loading, setLoading] = useState(!initialRecord);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"sign" | "reject" | "retry" | "save" | "cancel" | null>(null);
  const [cancellingConnId, setCancellingConnId] = useState<string | null>(null);
  const [urlPollExhausted, setUrlPollExhausted] = useState(false);
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onControlledOpenChange ?? setInternalOpen;

  // 编辑草稿(仅 pending 状态可编辑)
  const [draft, setDraft] = useState<PublishPayload | null>(() =>
    initialRecord ? structuredClone(initialRecord.payload) : null,
  );
  const [dirty, setDirty] = useState(false);
  const [activeTargetId, setActiveTargetId] = useState<string>(
    () => initialRecord?.payload.targets[0]?.connectionId ?? "",
  );
  const [previewIdx, setPreviewIdx] = useState(0);
  const [newTag, setNewTag] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [coverUploading, setCoverUploading] = useState(false);
  const [coverPreviewOpen, setCoverPreviewOpen] = useState(false);

  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const approvalIdRef = useRef(approvalId);
  approvalIdRef.current = approvalId;
  const lastFetchedRef = useRef<{ approvalId: string; generating: boolean } | null>(null);
  const prevOpenRef = useRef(open);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const syncFromServer = useCallback(
    (rec: ApprovalRecord) => {
      setApproval(rec);
      setDraft(structuredClone(rec.payload));
      setDirty(false);
      setActiveTargetId((prev) =>
        rec.payload.targets.some((t) => t.connectionId === prev)
          ? prev
          : (rec.payload.targets[0]?.connectionId ?? ""),
      );
      onChange?.(rec);
    },
    [onChange],
  );

  const fetchLatest = useCallback(
    async (opts?: { preserveError?: boolean }) => {
      const seq = ++reqSeqRef.current;
      try {
        const rec = adapter
          ? await adapter.get(approvalId, { refresh: true })
          : await approvalsApi.get(caller, approvalId, { refresh: true });
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        syncFromServer(rec);
        if (!opts?.preserveError) {
          setError(null);
        }
      } catch (err) {
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        setError(err instanceof Error ? err.message : "读取签核卡失败");
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [adapter, approvalId, caller, syncFromServer],
  );

  // 首次挂载、approvalId 原地替换、或回合从运行中变为结束时拉取权威状态(单次去重)
  useEffect(() => {
    const prev = lastFetchedRef.current;
    const idChanged = prev !== null && prev.approvalId !== approvalId;
    const finishedGenerating = Boolean(prev?.generating && !generating);
    lastFetchedRef.current = { approvalId, generating };

    if (idChanged) {
      setApproval(null);
      setDraft(null);
      setDirty(false);
      setLoading(true);
      setError(null);
      setBusy(null);
      setCancellingConnId(null);
      setUrlPollExhausted(false);
      setActiveTargetId("");
      setPreviewIdx(0);
      setNewTag("");
      setRejectOpen(false);
      setRejectReason("");
      setCoverUploading(false);
      setCoverPreviewOpen(false);
    }

    if (prev === null || idChanged || finishedGenerating) {
      void fetchLatest();
    }
  }, [approvalId, generating, fetchLatest]);

  // 点开详情弹窗时(无未保存草稿)主动拉一次最新状态,确保已排期/执行中卡片实时更新
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!wasOpen && open && !dirty && !generating) {
      void fetchLatest();
    }
  }, [open, dirty, generating, fetchLatest]);

  // 执行中自动轮询服务端权威状态,终态自动停止
  const approvalStatus = approval?.status;
  const awaitingPostUrl =
    (approvalStatus === "succeeded" || approvalStatus === "failed") &&
    Boolean(
      approval?.result?.targets?.some(
        (t) => t.status === "succeeded" && !isSafeHttpUrl(t.postUrl) && Boolean(t.jobId),
      ),
    );
  const hasProcessingTarget = Boolean(
    approval?.result?.targets?.some((t) => t.status === "processing"),
  );
  useEffect(() => {
    if (approvalStatus !== "executing" && approvalStatus !== "approved" && !hasProcessingTarget) {
      return;
    }
    const timer = setInterval(() => {
      void fetchLatest();
    }, 4000);
    return () => clearInterval(timer);
  }, [approvalStatus, hasProcessingTarget, fetchLatest]);

  // 已发布但平台尚未回填 postUrl 时,轻量轮询最多 6 次自动补齐跳转链接
  useEffect(() => {
    if (!awaitingPostUrl) {
      setUrlPollExhausted(false);
      return;
    }
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      void fetchLatest();
      if (attempts >= 6) {
        clearInterval(timer);
        setUrlPollExhausted(true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [awaitingPostUrl, fetchLatest]);

  const handleSaveDraft = async (): Promise<ApprovalRecord | null> => {
    if (!approval || approval.id !== approvalId || !draft || !dirty) return approval;
    setBusy("save");
    setError(null);
    try {
      const { media: _media, ...editablePayload } = draft;
      const updated = adapter
        ? await adapter.edit(approval.id, editablePayload, approval.version)
        : await approvalsApi.edit(caller, approval.id, editablePayload, approval.version);
      syncFromServer(updated);
      return updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存修改失败");
      void fetchLatest({ preserveError: true });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const handleSign = async () => {
    if (!approval || approval.id !== approvalId) return;
    setError(null);
    let current: ApprovalRecord | null = approval;
    if (dirty && draft) {
      current = await handleSaveDraft();
      if (!current) return;
    }
    setBusy("sign");
    try {
      const updated = adapter
        ? await adapter.sign(current.id, current.version)
        : await approvalsApi.sign(caller, current.id, current.version);
      syncFromServer(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "签核发布失败");
      void fetchLatest({ preserveError: true });
    } finally {
      setBusy(null);
    }
  };

  const handleReject = async () => {
    if (!approval || approval.id !== approvalId) return;
    setBusy("reject");
    setError(null);
    try {
      const updated = adapter
        ? await adapter.reject(approval.id, rejectReason.trim() || undefined, approval.version)
        : await approvalsApi.reject(
            caller,
            approval.id,
            rejectReason.trim() || undefined,
            approval.version,
          );
      syncFromServer(updated);
      setRejectOpen(false);
      setRejectReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "打回失败");
      void fetchLatest({ preserveError: true });
    } finally {
      setBusy(null);
    }
  };

  const handleRetry = async () => {
    if (!approval || approval.id !== approvalId) return;
    setBusy("retry");
    setError(null);
    try {
      const updated = adapter
        ? await adapter.retry(approval.id, approval.version)
        : await approvalsApi.retry(caller, approval.id, approval.version);
      syncFromServer(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "重新发布失败");
      void fetchLatest({ preserveError: true });
    } finally {
      setBusy(null);
    }
  };

  const handleCancelSchedule = async (connectionId?: string) => {
    if (!approval || approval.id !== approvalId) return;
    setBusy("cancel");
    setCancellingConnId(connectionId ?? null);
    setError(null);
    try {
      const updated = adapter
        ? await adapter.cancelSchedule(approval.id, {
            version: approval.version,
            connectionId,
          })
        : await approvalsApi.cancelSchedule(caller, approval.id, {
            version: approval.version,
            connectionId,
          });
      syncFromServer(updated);
      const partialFailed = updated.result?.targets?.some(
        (t) =>
          t.status === "scheduled" &&
          Boolean(t.error) &&
          (!connectionId || t.connectionId === connectionId),
      );
      if (partialFailed) {
        setError("部分账号取消排期失败，请查看各账号状态");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "取消排期失败");
      void fetchLatest({ preserveError: true });
    } finally {
      setBusy(null);
      setCancellingConnId(null);
    }
  };

  if (loading && !approval) {
    if (hideSummary) {
      return (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-sm">正在读取发布签核卡…</DialogTitle>
            </DialogHeader>
            <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin text-tide" />
              <span>加载中…</span>
            </div>
          </DialogContent>
        </Dialog>
      );
    }
    return (
      <div className="soft-card my-2 flex w-full max-w-lg items-center gap-3 border border-border px-3.5 py-3 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin text-tide" />
        <span>正在读取发布签核卡{fallbackTitle ? `「${fallbackTitle}」` : ""}…</span>
      </div>
    );
  }

  if (!approval || !draft) {
    if (hideSummary) {
      return (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-sm">无法打开签核卡</DialogTitle>
              <DialogDescription className="text-xs">
                {error ?? "未找到这张签核卡"}
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2 pt-2">
              <Button size="sm" variant="outline" onClick={() => void fetchLatest()}>
                重试
              </Button>
              <Button size="sm" onClick={() => setOpen(false)}>
                关闭
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      );
    }
    return (
      <div className="soft-card my-2 flex w-full max-w-lg items-center justify-between gap-3 border border-border px-3.5 py-3 text-xs text-muted-foreground">
        <span>{error ?? "未找到这张签核卡"}</span>
        <Button size="sm" variant="outline" onClick={() => void fetchLatest()}>
          重试
        </Button>
      </div>
    );
  }

  const isPending = approval.status === "pending";
  const isGenerating = Boolean(generating && isPending);
  const canEdit = isPending && !isGenerating;
  const payload = isPending ? draft : approval.payload;
  const targets = payload.targets ?? [];
  const mediaList = payload.media ?? [];
  const firstMedia = mediaList[0];
  const activeMedia = mediaList[previewIdx] ?? firstMedia;
  const hasVideo = mediaList.some((m) => m.kind === "video");
  const hasDoc = mediaList.some((m) => m.kind === "document");
  const contentType: "video" | "image" | "document" = hasDoc
    ? "document"
    : hasVideo
      ? "video"
      : "image";
  const effectiveCoverUrl = hasVideo
    ? isSafeHttpUrl(payload.coverUrl ?? undefined)
      ? (payload.coverUrl ?? undefined)
      : mediaList.find((m) => m.kind === "image" && isSafeHttpUrl(m.url))?.url
    : undefined;
  const hasExplicitCover = Boolean(payload.coverUrl && isSafeHttpUrl(payload.coverUrl));

  const isScheduledMode = Boolean(payload.scheduleAt || targets.some((t) => Boolean(t.scheduleAt)));
  const cardTitle =
    payload.title ||
    fallbackTitle ||
    payload.body
      .split(/\r?\n/)
      .find((l) => l.trim())
      ?.trim()
      .slice(0, 48) ||
    "发布签核卡";
  const targetSummary = targets
    .map((t) => `${platformLabel(t.platform)}${t.handle ? ` ${t.handle}` : ""}`)
    .join(" · ");
  const firstSchedule = payload.scheduleAt ?? targets.find((t) => t.scheduleAt)?.scheduleAt ?? null;
  const hasRetryableFailure =
    approval.status === "failed" &&
    (!approval.result?.targets?.length ||
      approval.result.targets.some((t) => t.status === "failed"));
  const canCancelStatus = approval.status === "succeeded" || approval.status === "failed";
  const hasCancellableSchedule =
    canCancelStatus &&
    Boolean(
      approval.result?.targets?.some((t) => t.status === "scheduled" && Boolean(t.scheduleJobId)),
    );
  const publishedLinks = (approval.result?.targets ?? []).filter(
    (t): t is PublishTargetResult & { postUrl: string } =>
      t.status === "succeeded" && isSafeHttpUrl(t.postUrl),
  );

  const activeTarget = targets.find((t) => t.connectionId === activeTargetId) ?? targets[0] ?? null;

  const updateTarget = (connectionId: string, patch: Partial<PublishTarget>) => {
    if (!canEdit) return;
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        targets: prev.targets.map((t) =>
          t.connectionId === connectionId ? { ...t, ...patch } : t,
        ),
      };
    });
    setDirty(true);
  };

  const updateTargetOption = (connectionId: string, key: string, value: unknown) => {
    if (!canEdit) return;
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        targets: prev.targets.map((t) => {
          if (t.connectionId !== connectionId) return t;
          const nextOpts: Record<string, unknown> = { ...(t.options ?? {}) };
          if (value === undefined) {
            delete nextOpts[key];
          } else {
            nextOpts[key] = value;
          }
          return {
            ...t,
            options: Object.keys(nextOpts).length > 0 ? nextOpts : undefined,
          };
        }),
      };
    });
    setDirty(true);
  };

  const toggleScheduledMode = (checked: boolean) => {
    if (!canEdit) return;
    const defaultTime = new Date(Date.now() + 60 * 60_000).toISOString();
    setDraft((prev) => {
      if (!prev) return prev;
      if (!checked) {
        return {
          ...prev,
          scheduleAt: null,
          targets: prev.targets.map((t) => ({ ...t, scheduleAt: null })),
        };
      }
      return {
        ...prev,
        scheduleAt: prev.scheduleAt ?? defaultTime,
        targets: prev.targets.map((t) => ({
          ...t,
          scheduleAt: t.scheduleAt ?? prev.scheduleAt ?? defaultTime,
        })),
      };
    });
    setDirty(true);
  };

  const activePlatform = activeTarget?.platform.toLowerCase() ?? "";
  const activeLimits = getPlatformTextLimit(activePlatform);
  const activeBody = activeTarget ? (activeTarget.body ?? payload.body) : payload.body;
  const activeTitle = activeTarget
    ? (activeTarget.title ?? payload.title ?? "")
    : (payload.title ?? "");
  const activeTags = activeTarget ? (activeTarget.hashtags ?? payload.hashtags) : payload.hashtags;
  const activeOptions = (activeTarget?.options ?? {}) as Record<string, unknown>;

  const composedForCount = composePublishText(activeBody, activeTags, activePlatform);
  const bodyLen = countPlatformText(composedForCount, activeLimits.countUnit);
  const titleLen = Array.from(activeTitle).length;
  const preflightWarns = Array.isArray(payload.preflightWarns) ? payload.preflightWarns : [];

  const handleAddTag = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !activeTarget) return;
    const cleaned = newTag.trim().replace(/^#+/, "");
    if (!cleaned) return;
    if (!activeTags.includes(cleaned)) {
      updateTarget(activeTarget.connectionId, { hashtags: [...activeTags, cleaned] });
    }
    setNewTag("");
  };

  const handleRemoveTag = (tag: string) => {
    if (!canEdit || !activeTarget) return;
    updateTarget(activeTarget.connectionId, {
      hashtags: activeTags.filter((t) => t !== tag),
    });
  };

  const handleCoverUpload = async (file: File) => {
    if (!canEdit || !approval || approval.id !== approvalId) return;
    if (!file.type.startsWith("image/")) {
      setError("封面仅支持图片文件（JPG / PNG / WebP）");
      return;
    }
    setCoverUploading(true);
    setError(null);
    try {
      const asset = adapter?.uploadCover
        ? await adapter.uploadCover(approval.workspaceId, file)
        : await uploadWorkspaceFile({
            caller,
            workspaceId: approval.workspaceId,
            file,
            tags: ["封面"],
          });
      if (!mountedRef.current || approval.id !== approvalIdRef.current) return;
      setDraft((prev) => (prev ? { ...prev, coverUrl: asset.url } : prev));
      setDirty(true);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : "上传封面失败，请重试");
    } finally {
      if (mountedRef.current) {
        setCoverUploading(false);
      }
    }
  };

  const handleClearCover = () => {
    if (!canEdit) return;
    setDraft((prev) => (prev ? { ...prev, coverUrl: null } : prev));
    setDirty(true);
  };

  return (
    <>
      {/* 对话内紧凑签核卡(对齐原型 SignOffCard) */}
      {!hideSummary && (
        <div
          aria-busy={isGenerating}
          className={`soft-card relative my-2 w-full max-w-xl overflow-hidden border border-border px-3.5 py-3 transition-colors ${
            isGenerating ? "select-none" : "hover:border-harbor/30"
          }`}
        >
          <div className={`flex items-center gap-3.5 ${isGenerating ? "pointer-events-none" : ""}`}>
            <button
              type="button"
              disabled={isGenerating}
              tabIndex={isGenerating ? -1 : undefined}
              onClick={() => setOpen(true)}
              className="relative flex h-12 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground cursor-pointer"
              aria-label="查看发布详情"
            >
              {firstMedia?.kind === "image" ? (
                <img src={firstMedia.url} alt={cardTitle} className="size-full object-cover" />
              ) : firstMedia?.kind === "video" ? (
                effectiveCoverUrl ? (
                  <img src={effectiveCoverUrl} alt={cardTitle} className="size-full object-cover" />
                ) : (
                  <Film className="size-4 text-tide" />
                )
              ) : firstMedia?.kind === "document" ? (
                <FileText className="size-4 text-harbor" />
              ) : (
                <ImageIcon className="size-4 opacity-60" />
              )}
            </button>

            <button
              type="button"
              disabled={isGenerating}
              tabIndex={isGenerating ? -1 : undefined}
              onClick={() => setOpen(true)}
              className="min-w-0 flex-1 text-left cursor-pointer"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-semibold text-foreground">{cardTitle}</span>
                {statusBadge(approval.status, approval.result)}
              </div>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {targetSummary} · {formatScheduleLabel(firstSchedule)}
              </p>
              {approval.result?.summary && approval.status !== "pending" ? (
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  {approval.result.summary}
                </p>
              ) : null}
            </button>

            <div className="flex shrink-0 items-center gap-1.5">
              {isPending && (
                <Button
                  size="sm"
                  disabled={busy !== null || isGenerating}
                  tabIndex={isGenerating ? -1 : undefined}
                  onClick={() => void handleSign()}
                  className="h-8 bg-beacon px-3 text-xs text-white hover:bg-beacon/90"
                >
                  {busy === "sign" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Check className="size-3.5" />
                  )}
                  通过审核
                </Button>
              )}
              {hasRetryableFailure && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void handleRetry()}
                  className="h-8 px-2.5 text-xs"
                >
                  {busy === "retry" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="size-3.5" />
                  )}
                  重新发布
                </Button>
              )}
              {hasCancellableSchedule && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void handleCancelSchedule()}
                  className="h-8 px-2.5 text-xs text-muted-foreground hover:text-destructive"
                >
                  {busy === "cancel" && cancellingConnId === null ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <X className="size-3.5" />
                  )}
                  撤回排期
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={isGenerating}
                tabIndex={isGenerating ? -1 : undefined}
                onClick={() => setOpen(true)}
                className="h-8 px-2.5 text-xs"
              >
                详情
                <ExternalLink className="size-3" />
              </Button>
            </div>
          </div>

          {isGenerating && (
            <div
              role="status"
              aria-live="polite"
              className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-card/75 backdrop-blur-[1.5px] cursor-wait"
            >
              <Loader2 className="size-4 animate-spin text-tide" />
              <span className="text-xs font-medium text-foreground">卡片生成中…</span>
            </div>
          )}

          {(publishedLinks.length > 0 || (awaitingPostUrl && !urlPollExhausted)) && (
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/50 pt-2 text-xs">
              {targets.length === 1 && publishedLinks.length === 1 ? (
                <a
                  href={publishedLinks[0]?.postUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-harbor hover:underline"
                >
                  <Link2 className="size-3.5" />
                  <span>查看已发布内容</span>
                  <ExternalLink className="size-3" />
                </a>
              ) : publishedLinks.length > 0 ? (
                <>
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Link2 className="size-3" />
                    已发布内容：
                  </span>
                  {publishedLinks.map((link) => (
                    <a
                      key={link.connectionId}
                      href={link.postUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-harbor transition-colors hover:bg-muted hover:underline"
                    >
                      <PlatformIcon platform={link.platform} className="size-3" />
                      <span>{link.handle || platformLabel(link.platform)}</span>
                      <ExternalLink className="size-2.5" />
                    </a>
                  ))}
                  {awaitingPostUrl && !urlPollExhausted && (
                    <span className="text-[11px] text-muted-foreground">其余链接生成中…</span>
                  )}
                </>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Link2 className="size-3" />
                  <span>真实链接生成中…（平台处理后自动出现）</span>
                </span>
              )}
            </div>
          )}

          {error && (
            <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-1.5 text-xs text-[var(--status-err-fg)]">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}
        </div>
      )}

      {/* 详情与多账号配置弹窗(对齐原型左预览 + 右排期 + 下分平台配置) */}
      <Dialog
        open={open && !isGenerating}
        onOpenChange={(next) => {
          if (!isGenerating) setOpen(next);
        }}
      >
        <DialogContent className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-2xl">
          <DialogHeader className="border-b border-border/60 px-5 py-4">
            <div className="flex flex-wrap items-center gap-2 pr-6">
              <DialogTitle className="text-base">{cardTitle}</DialogTitle>
              {isGenerating ? (
                <Badge variant="lumi" className="gap-1">
                  <Loader2 className="size-3 animate-spin" />
                  卡片生成中
                </Badge>
              ) : (
                statusBadge(approval.status, approval.result)
              )}
            </div>
            <DialogDescription className="text-xs">
              {targetSummary} · {formatScheduleLabel(firstSchedule)}
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {isGenerating && (
              <div className="flex items-center gap-2 rounded-xl bg-muted/60 px-3.5 py-2.5 text-xs text-tide">
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
                <span>卡片正在生成中，等本轮回复完成后即可编辑或审核。</span>
              </div>
            )}
            {/* 上半区:左 152px 竖版预览 + 右侧按账号独立排期 */}
            <div className="grid gap-5 sm:grid-cols-[152px_minmax(0,1fr)]">
              <div className="flex flex-col gap-2">
                <div className="relative flex aspect-[9/14] w-full items-center justify-center overflow-hidden rounded-xl border border-border/60 bg-muted/40">
                  {activeMedia?.kind === "image" ? (
                    <img
                      src={activeMedia.url}
                      alt={activeMedia.name ?? cardTitle}
                      className="size-full object-cover"
                    />
                  ) : activeMedia?.kind === "video" ? (
                    <video
                      src={activeMedia.url}
                      poster={effectiveCoverUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="size-full bg-black object-contain"
                    >
                      <track kind="captions" />
                    </video>
                  ) : activeMedia?.kind === "document" ? (
                    <div className="flex flex-col items-center gap-1.5 px-3 text-center text-xs text-muted-foreground">
                      <FileText className="size-6 text-harbor" />
                      <span className="line-clamp-2 break-all">
                        {activeMedia.name ?? "PDF 文档"}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-xs text-muted-foreground">
                      <ImageIcon className="size-5 opacity-50" />
                      <span>纯文本发布</span>
                    </div>
                  )}
                </div>

                {mediaList.length > 1 && (
                  <div className="grid grid-cols-4 gap-1">
                    {mediaList.slice(0, 4).map((m, idx) => (
                      <button
                        key={m.assetId ?? m.url}
                        type="button"
                        onClick={() => setPreviewIdx(idx)}
                        className={`h-8 overflow-hidden rounded-md border bg-muted/40 cursor-pointer ${
                          previewIdx === idx
                            ? "ring-2 ring-harbor ring-offset-1"
                            : "opacity-70 hover:opacity-100"
                        }`}
                      >
                        {m.kind === "image" ? (
                          <img
                            src={m.url}
                            alt={m.name ?? "素材"}
                            className="size-full object-cover"
                          />
                        ) : (
                          <span className="grid size-full place-items-center text-[10px] text-muted-foreground">
                            {m.kind === "video" ? "视频" : "文档"}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}

                {hasVideo && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-medium text-muted-foreground">封面</span>
                      {canEdit && (
                        <div className="flex items-center gap-2">
                          {hasExplicitCover && (
                            <button
                              type="button"
                              disabled={coverUploading}
                              onClick={handleClearCover}
                              className="text-[11px] text-muted-foreground transition-colors hover:text-destructive cursor-pointer disabled:opacity-50"
                            >
                              清除
                            </button>
                          )}
                          <label
                            className={`text-[11px] font-medium text-harbor transition-colors hover:text-harbor/80 ${
                              coverUploading ? "pointer-events-none opacity-50" : "cursor-pointer"
                            }`}
                          >
                            {coverUploading ? "上传中…" : "更换"}
                            <input
                              type="file"
                              accept="image/*"
                              hidden
                              disabled={coverUploading}
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) void handleCoverUpload(f);
                                e.target.value = "";
                              }}
                            />
                          </label>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={!effectiveCoverUrl || coverUploading}
                      onClick={() => {
                        if (effectiveCoverUrl) setCoverPreviewOpen(true);
                      }}
                      aria-label="查看封面大图"
                      className={`flex w-full items-center gap-2 rounded-xl border border-border/80 bg-card p-1.5 text-left transition-colors ${
                        effectiveCoverUrl
                          ? "cursor-zoom-in hover:border-foreground/25"
                          : "cursor-default opacity-85"
                      }`}
                    >
                      <span className="flex h-10 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/50 bg-muted/60">
                        {coverUploading ? (
                          <Loader2 className="size-3.5 animate-spin text-tide" />
                        ) : effectiveCoverUrl ? (
                          <img
                            src={effectiveCoverUrl}
                            alt="视频封面"
                            className="size-full object-cover"
                          />
                        ) : (
                          <ImageIcon className="size-3.5 text-muted-foreground/60" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11px] font-medium text-foreground">
                          {coverUploading
                            ? "正在上传封面"
                            : effectiveCoverUrl
                              ? "视频封面"
                              : "默认抽帧封面"}
                        </span>
                        <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                          {effectiveCoverUrl
                            ? "点击查看大图"
                            : canEdit
                              ? "可点上方更换"
                              : "未自定义"}
                        </span>
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* 右侧:什么时候发 + 各账号独立排期 */}
              <div className="flex min-w-0 flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">什么时候发</span>
                  {canEdit && (
                    <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                      <span>定时发</span>
                      <input
                        type="checkbox"
                        checked={isScheduledMode}
                        onChange={(e) => toggleScheduledMode(e.target.checked)}
                        className="accent-harbor"
                      />
                    </label>
                  )}
                </div>

                {!isScheduledMode && (
                  <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                    审核通过后立即发出{canEdit ? " · 可打开右上角「定时发」按账号单独排期" : ""}
                  </p>
                )}

                <div className="divide-y divide-border/50 rounded-xl border border-border/60 bg-muted/25">
                  {targets.map((t) => {
                    const effSchedule =
                      t.scheduleAt !== undefined ? t.scheduleAt : payload.scheduleAt;
                    const resRow = approval.result?.targets?.find(
                      (r) => r.connectionId === t.connectionId,
                    );
                    return (
                      <div key={t.connectionId} className="space-y-1 px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <PlatformIcon platform={t.platform} className="size-4 shrink-0" />
                            <span className="truncate font-medium text-foreground">
                              {t.handle || platformLabel(t.platform)}
                            </span>
                          </div>

                          {canEdit && isScheduledMode ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-card px-2 py-0.5 ring-1 ring-border/60">
                              <Clock className="size-3 text-muted-foreground" />
                              <input
                                type="datetime-local"
                                value={toDatetimeLocalValue(effSchedule)}
                                onChange={(e) => {
                                  const iso = fromDatetimeLocalValue(e.target.value);
                                  if (iso) updateTarget(t.connectionId, { scheduleAt: iso });
                                }}
                                aria-label={`${platformLabel(t.platform)} 发布时间`}
                                className="bg-transparent font-mono text-[11px] text-foreground outline-none"
                              />
                            </span>
                          ) : resRow ? (
                            <div className="flex items-center gap-2">
                              {targetResultBadge(resRow)}
                              {canCancelStatus &&
                                resRow.status === "scheduled" &&
                                resRow.scheduleJobId && (
                                  <button
                                    type="button"
                                    disabled={busy !== null}
                                    onClick={() => void handleCancelSchedule(t.connectionId)}
                                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-destructive disabled:opacity-50 cursor-pointer"
                                  >
                                    {busy === "cancel" && cancellingConnId === t.connectionId ? (
                                      <Loader2 className="size-3 animate-spin" />
                                    ) : (
                                      <X className="size-3" />
                                    )}
                                    取消排期
                                  </button>
                                )}
                              {isSafeHttpUrl(resRow.postUrl) && (
                                <a
                                  href={resRow.postUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-medium text-harbor hover:underline"
                                >
                                  查看已发布内容
                                  <ExternalLink className="size-3" />
                                </a>
                              )}
                            </div>
                          ) : effSchedule ? (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {formatScheduleLabel(effSchedule)}
                            </span>
                          ) : null}
                        </div>
                        {resRow?.error && (
                          <p className="text-[11px] text-[var(--status-err-fg)]">{resRow.error}</p>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="mt-auto space-y-1.5">
                  <div className="rounded-lg bg-[var(--status-ok-bg)]/60 px-3 py-2 text-[11px] text-[var(--status-ok-fg)]">
                    ✓ 已通过出卡预检 · 目标 {targets.length} 个账号
                    {mediaList.length > 0 ? ` · 附带 ${mediaList.length} 个素材` : ""}
                  </div>
                  {preflightWarns.length > 0 && (
                    <div className="space-y-1 rounded-lg bg-[var(--status-warn-bg)]/80 px-3 py-2 text-[11px] text-[var(--status-warn-fg)]">
                      {preflightWarns.map((w, idx) => (
                        <div
                          key={`${w.code}-${w.connectionId ?? idx}`}
                          className="flex items-start gap-1.5"
                        >
                          <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                          <span>{w.message}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 下半区:各平台/账号独立发布配置 */}
            {targets.length > 0 && activeTarget && (
              <div className="space-y-3 border-t border-border/60 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {isPending ? "各平台发布配置" : "已冻结的发布内容"}
                  </span>
                  <div className="inline-flex flex-wrap gap-1 rounded-lg bg-muted p-0.5">
                    {targets.map((t) => {
                      const selected = t.connectionId === activeTarget.connectionId;
                      return (
                        <button
                          key={t.connectionId}
                          type="button"
                          onClick={() => setActiveTargetId(t.connectionId)}
                          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                            selected
                              ? "bg-card text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          <PlatformIcon platform={t.platform} className="size-3.5" />
                          <span>{platformLabel(t.platform)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 标题(YouTube / Pinterest 或已有标题时显示) */}
                {(activePlatform === "youtube" ||
                  activePlatform === "pinterest" ||
                  activeTitle) && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <label htmlFor={`apv-title-${approval.id}`}>
                        {platformLabel(activePlatform)} 标题
                      </label>
                      {activeLimits.title !== null && (
                        <span
                          className={`font-mono tabular-nums ${
                            titleLen > activeLimits.title ? "text-[var(--status-err-fg)]" : ""
                          }`}
                        >
                          {titleLen} / {activeLimits.title}
                        </span>
                      )}
                    </div>
                    <Input
                      id={`apv-title-${approval.id}`}
                      value={activeTitle}
                      disabled={!canEdit}
                      onChange={(e) =>
                        updateTarget(activeTarget.connectionId, { title: e.target.value })
                      }
                      placeholder="输入视频或帖子标题"
                      className="h-8.5 text-xs"
                    />
                  </div>
                )}

                {/* 正文文案 */}
                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <label htmlFor={`apv-body-${approval.id}`}>
                      {activePlatform === "youtube"
                        ? "简介（前两行会显示在搜索结果里）"
                        : `${platformLabel(activePlatform)} 文案`}
                    </label>
                    <span
                      className={`font-mono tabular-nums ${
                        bodyLen > activeLimits.body ? "text-[var(--status-err-fg)]" : ""
                      }`}
                    >
                      {bodyLen.toLocaleString()} / {activeLimits.body.toLocaleString()}
                    </span>
                  </div>
                  <textarea
                    id={`apv-body-${approval.id}`}
                    value={activeBody}
                    disabled={!canEdit}
                    onChange={(e) =>
                      updateTarget(activeTarget.connectionId, { body: e.target.value })
                    }
                    rows={4}
                    className="w-full rounded-xl border border-input bg-card px-3 py-2 text-xs leading-relaxed text-foreground outline-none focus:ring-2 focus:ring-ring disabled:opacity-75"
                  />
                </div>

                {/* 平台级真实支持的高级选项(对齐 LumiPath 8 平台权威 schema) */}
                <PlatformPublishOptions
                  key={`${approval.id}:${activeTarget.connectionId}`}
                  platform={activePlatform}
                  options={activeOptions}
                  contentType={contentType}
                  hasCustomCover={Boolean(effectiveCoverUrl)}
                  disabled={!canEdit}
                  onChange={(key, value) =>
                    updateTargetOption(activeTarget.connectionId, key, value)
                  }
                />

                {/* 话题标签(对齐原型行内输入框风格) */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <Tag className="size-3 text-muted-foreground" />
                  {activeTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] text-secondary-foreground"
                    >
                      #{tag.replace(/^#+/, "")}
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => handleRemoveTag(tag)}
                          aria-label={`去掉 ${tag}`}
                          className="text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          <X className="size-2.5" />
                        </button>
                      )}
                    </span>
                  ))}
                  {canEdit && (
                    <form onSubmit={handleAddTag} className="inline-flex">
                      <input
                        value={newTag}
                        onChange={(e) => setNewTag(e.target.value)}
                        placeholder="+ 加标签，回车"
                        className="w-24 bg-transparent text-[11px] text-foreground placeholder:text-muted-foreground outline-none"
                      />
                    </form>
                  )}
                </div>
              </div>
            )}

            {payload.why && (
              <div className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">发布说明：</span>
                {payload.why}
              </div>
            )}

            {approval.rejectReason && (
              <div className="rounded-lg bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-fg)]">
                打回原因：{approval.rejectReason}
              </div>
            )}

            {(publishedLinks.length > 0 || awaitingPostUrl) && (
              <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/50 pt-2 text-xs">
                {publishedLinks.length === 1 ? (
                  <a
                    href={publishedLinks[0]?.postUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 font-medium text-harbor hover:underline"
                  >
                    <Link2 className="size-3.5" />
                    <span>查看已发布内容</span>
                    <ExternalLink className="size-3" />
                  </a>
                ) : publishedLinks.length > 1 ? (
                  <>
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <Link2 className="size-3" />
                      已发布内容：
                    </span>
                    {publishedLinks.map((link) => (
                      <a
                        key={link.connectionId}
                        href={link.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-harbor transition-colors hover:bg-muted hover:underline"
                      >
                        <PlatformIcon platform={link.platform} className="size-3" />
                        <span>{link.handle || platformLabel(link.platform)}</span>
                        <ExternalLink className="size-2.5" />
                      </a>
                    ))}
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Link2 className="size-3" />
                    <span>真实链接生成中…（平台处理后自动出现）</span>
                  </span>
                )}
              </div>
            )}
          </div>

          {error && (
            <div className="flex items-center gap-1.5 border-t border-border/60 bg-[var(--status-err-bg)] px-5 py-2 text-xs text-[var(--status-err-fg)]">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}

          {/* 底部操作栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/35 px-5 py-3">
            {isPending ? (
              rejectOpen ? (
                <div className="flex w-full items-center gap-2">
                  <Input
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="填写打回原因（可选）"
                    className="h-8 flex-1 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy !== null}
                    onClick={() => void handleReject()}
                    className="h-8 text-xs"
                  >
                    确认打回
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setRejectOpen(false)}
                    className="h-8 text-xs"
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null || isGenerating}
                    onClick={() => setRejectOpen(true)}
                    className="h-8 text-xs text-muted-foreground hover:text-destructive"
                  >
                    打回
                  </Button>
                  <div className="flex items-center gap-2">
                    {dirty && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy !== null || isGenerating}
                        onClick={() => void handleSaveDraft()}
                        className="h-8 text-xs"
                      >
                        {busy === "save" ? <Loader2 className="size-3.5 animate-spin" /> : null}
                        保存修改
                      </Button>
                    )}
                    <Button
                      size="sm"
                      disabled={busy !== null || isGenerating || coverUploading}
                      onClick={() => void handleSign()}
                      className="h-8 bg-beacon px-4 text-xs text-white hover:bg-beacon/90"
                    >
                      {busy === "sign" || isGenerating ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Check className="size-3.5" />
                      )}
                      {isGenerating
                        ? "卡片生成中"
                        : isScheduledMode
                          ? "审核通过并排期"
                          : "审核通过并发布"}
                    </Button>
                  </div>
                </>
              )
            ) : hasRetryableFailure || hasCancellableSchedule ? (
              <div className="flex w-full items-center justify-between gap-2">
                <div>
                  {hasCancellableSchedule && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() => void handleCancelSchedule()}
                      className="h-8 text-xs text-muted-foreground hover:text-destructive"
                    >
                      {busy === "cancel" && cancellingConnId === null ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <X className="size-3.5" />
                      )}
                      撤回排期
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {hasRetryableFailure && (
                    <Button
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void handleRetry()}
                      className="h-8 bg-beacon px-4 text-xs text-white hover:bg-beacon/90"
                    >
                      {busy === "retry" ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="size-3.5" />
                      )}
                      重新发布失败账号
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setOpen(false)}
                    className="h-8 text-xs"
                  >
                    完成
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex w-full items-center justify-end gap-2">
                {publishedLinks.length === 1 && (
                  <Button size="sm" variant="outline" asChild className="h-8 text-xs text-harbor">
                    <a href={publishedLinks[0]?.postUrl} target="_blank" rel="noopener noreferrer">
                      <Link2 className="size-3.5" />
                      查看已发布内容
                      <ExternalLink className="size-3" />
                    </a>
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setOpen(false)}
                  className="h-8 text-xs"
                >
                  完成
                </Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* 封面大图预览弹窗 */}
      <Dialog
        open={coverPreviewOpen && Boolean(effectiveCoverUrl)}
        onOpenChange={setCoverPreviewOpen}
      >
        <DialogContent className="sm:max-w-md p-3">
          <DialogHeader className="px-2 pt-1 pb-2">
            <DialogTitle className="text-sm">视频封面预览</DialogTitle>
            <DialogDescription className="text-xs">
              TikTok、YouTube、Instagram、Facebook 发布视频时将使用此封面。
            </DialogDescription>
          </DialogHeader>
          {effectiveCoverUrl && (
            <div className="flex max-h-[70vh] items-center justify-center overflow-hidden rounded-xl bg-black/90">
              <img
                src={effectiveCoverUrl}
                alt="视频封面大图"
                className="max-h-[70vh] w-auto object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
