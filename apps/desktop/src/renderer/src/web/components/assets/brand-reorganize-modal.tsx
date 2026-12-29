import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  FileText,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  type Caller,
  type OnboardingAccountPersonaDraft,
  type OnboardingDocDraft,
  type OnboardingProgressStep,
  type OnboardingQaDraft,
  type OnboardingQuestionDraft,
  onboardingApi,
} from "@/lib/api";
import { uploadWorkspaceFile } from "@/lib/uploads";
import { cn } from "@/lib/utils";

const MAX_FILES = 5;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const ACCEPT_DOCS = ".pdf,.docx,.txt,.md,.markdown,.csv,.json";

interface PendingFile {
  localId: string;
  file?: File;
  assetId?: string;
  name: string;
  sizeBytes: number;
}

interface EditableQa extends OnboardingQaDraft {
  localId: string;
}

type ModalPhase = "input" | "processing" | "review";

export interface BrandReorganizeModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  identity: Caller;
  workspaceId: string;
  workspaceName: string | null;
  onCompleted: () => void;
  onToast: (msg: string) => void;
}

export function BrandReorganizeModal({
  open,
  onOpenChange,
  identity,
  workspaceId,
  workspaceName,
  onCompleted,
  onToast,
}: BrandReorganizeModalProps) {
  const [phase, setPhase] = useState<ModalPhase>("input");
  const [loadingInit, setLoadingInit] = useState(false);

  // 阶段 1：来源输入
  const [siteUrl, setSiteUrl] = useState("");
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [persistedAssetIds, setPersistedAssetIds] = useState<string[]>([]);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 阶段 2：整理进度
  const [progress, setProgress] = useState<OnboardingProgressStep[]>([]);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [pollSeq, setPollSeq] = useState(0);

  // 阶段 3：核对草稿
  const [docs, setDocs] = useState<OnboardingDocDraft[]>([]);
  const [enabledDocIds, setEnabledDocIds] = useState<Set<string>>(new Set());
  const [accountPersonas, setAccountPersonas] = useState<OnboardingAccountPersonaDraft[]>([]);
  const [enabledAccountIds, setEnabledAccountIds] = useState<Set<string>>(new Set());
  const [qa, setQa] = useState<EditableQa[]>([]);
  const [questions, setQuestions] = useState<OnboardingQuestionDraft[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);

  const applyDraft = useCallback(
    (
      draft: {
        docs: OnboardingDocDraft[];
        qa: OnboardingQaDraft[];
        questions: OnboardingQuestionDraft[];
        accounts?: OnboardingAccountPersonaDraft[];
      } | null,
      savedAnswers: Record<string, string>,
    ) => {
      if (!draft) return;
      setDocs(draft.docs);
      setEnabledDocIds(new Set(draft.docs.map((d) => d.id)));
      const nextAccounts = draft.accounts ?? [];
      setAccountPersonas(nextAccounts);
      setEnabledAccountIds(new Set(nextAccounts.map((a) => a.connectionId)));
      setQa(
        draft.qa.map((item, i) => ({
          ...item,
          localId: `qa-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        })),
      );
      setQuestions(draft.questions);
      setAnswers(savedAnswers ?? {});
    },
    [],
  );

  // 打开弹窗时读取该工作区当前已存的官网地址和补充资料 ID
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPhase("input");
    setFieldError(null);
    setAnalyzeError(null);
    setFiles([]);
    setLoadingInit(true);

    onboardingApi
      .get(identity, workspaceId)
      .then((state) => {
        if (cancelled) return;
        setSiteUrl(state.siteUrl ?? "");
        setPersistedAssetIds(state.sourceAssetIds ?? []);
        setProgress(state.progress ?? []);
        if (state.status === "processing") {
          setPhase("processing");
          setPollSeq((n) => n + 1);
        }
      })
      .catch(() => {
        // 首次未做过引导时忽略
      })
      .finally(() => {
        if (!cancelled) setLoadingInit(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, identity, workspaceId]);

  // 阶段 2 轮询整理进度
  useEffect(() => {
    if (!open || phase !== "processing" || pollSeq < 0) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      try {
        const state = await onboardingApi.get(identity, workspaceId);
        if (cancelled) return;
        setProgress(state.progress ?? []);
        if (state.status === "review") {
          applyDraft(state.draft, state.answers);
          setAnalyzeError(null);
          setPhase("review");
          return;
        }
        if (state.status === "failed") {
          setAnalyzeError(state.error ?? "整理品牌资料失败，请重试");
          return;
        }
      } catch (err) {
        if (!cancelled) {
          setAnalyzeError(err instanceof Error ? err.message : "查询整理进度失败");
          return;
        }
      }
      if (!cancelled) {
        timer = setTimeout(() => void tick(), 1500);
      }
    };

    timer = setTimeout(() => void tick(), 1000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, phase, pollSeq, identity, workspaceId, applyDraft]);

  const handlePickFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const picked = Array.from(list);
    const totalExisting = persistedAssetIds.length + files.length;
    if (totalExisting + picked.length > MAX_FILES) {
      setFieldError(`最多保留 ${MAX_FILES} 份补充资料`);
      return;
    }
    const next = [...files];
    for (const raw of picked) {
      if (raw.size > MAX_FILE_BYTES) {
        setFieldError(`「${raw.name}」超过 20MB 上限`);
        return;
      }
      next.push({
        localId: `${raw.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        file: raw,
        name: raw.name,
        sizeBytes: raw.size,
      });
    }
    setFieldError(null);
    setFiles(next);
  };

  const handleStartAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmedUrl = siteUrl.trim();
    if (trimmedUrl) {
      try {
        const parsed = new URL(trimmedUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          setFieldError("官网地址请以 http:// 或 https:// 开头");
          return;
        }
      } catch {
        setFieldError("官网地址格式不对，例如 https://aivisual.studio");
        return;
      }
    }

    if (!trimmedUrl && persistedAssetIds.length === 0 && files.length === 0) {
      setFieldError("请填写品牌官网，或上传至少一份补充资料");
      return;
    }

    setFieldError(null);
    setAnalyzeError(null);
    setSubmitting(true);

    try {
      const uploadedIds = [...persistedAssetIds];
      const updatedFiles: PendingFile[] = [];
      for (const item of files) {
        if (item.assetId) {
          if (!uploadedIds.includes(item.assetId)) uploadedIds.push(item.assetId);
          updatedFiles.push(item);
        } else if (item.file) {
          const asset = await uploadWorkspaceFile({
            caller: identity,
            workspaceId,
            file: item.file,
          });
          if (!uploadedIds.includes(asset.id)) uploadedIds.push(asset.id);
          updatedFiles.push({ ...item, assetId: asset.id, file: undefined });
        }
      }
      setFiles(updatedFiles);
      setPersistedAssetIds(uploadedIds);

      await onboardingApi.saveBrand(identity, workspaceId, {
        siteUrl: trimmedUrl,
        sourceAssetIds: uploadedIds,
      });
      const started = await onboardingApi.analyze(identity, workspaceId);
      setProgress(started.progress ?? []);
      setPhase("processing");
      setPollSeq((n) => n + 1);
    } catch (err) {
      setFieldError(err instanceof Error ? err.message : "启动品牌资料整理失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryAnalyze = async () => {
    setAnalyzeError(null);
    try {
      const started = await onboardingApi.analyze(identity, workspaceId);
      setProgress(started.progress ?? []);
      setPollSeq((n) => n + 1);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : "重试失败");
    }
  };

  const handleConfirm = async () => {
    if (confirming) return;
    const selectedDocs = docs.filter((d) => enabledDocIds.has(d.id) && d.body.trim().length > 0);
    const selectedAccounts = accountPersonas.filter(
      (a) => enabledAccountIds.has(a.connectionId) && a.body.trim().length > 0,
    );
    const validQa: OnboardingQaDraft[] = qa
      .filter((item) => item.q.trim() && item.a.trim())
      .map(({ q, a, from }) => ({ q, a, from }));
    if (selectedDocs.length === 0 && selectedAccounts.length === 0 && validQa.length === 0) {
      onToast("请至少保留一份品牌资料、账号人设或一条常见问答");
      return;
    }
    setConfirming(true);
    try {
      await onboardingApi.confirm(identity, workspaceId, {
        docs: selectedDocs,
        qa: validQa,
        answers,
        accounts: selectedAccounts,
      });
      onToast("品牌资料已重新整理并更新到知识库");
      onOpenChange(false);
      onCompleted();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "保存知识库失败");
    } finally {
      setConfirming(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-tide" />
            重新整理「{workspaceName ?? "当前空间"}」品牌资料
          </DialogTitle>
          <DialogDescription>
            {phase === "input" &&
              "填写或更新品牌官网与补充文档，Lumi 会重新抓取并整理品牌定位、口径与常见问答。"}
            {phase === "processing" && "正在读取官网与补充资料并起草知识库文档，完成后可核对修改。"}
            {phase === "review" && "核对并按需修改以下草稿，确认后会更新到当前空间的品牌知识库。"}
          </DialogDescription>
        </DialogHeader>

        {loadingInit ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> 正在读取当前品牌来源…
          </div>
        ) : phase === "input" ? (
          <form onSubmit={(e) => void handleStartAnalyze(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="reorg-site-url"
                className="flex items-center gap-1.5 text-xs font-medium text-foreground"
              >
                <Globe className="size-3.5 text-muted-foreground" /> 品牌官网（选填）
              </label>
              <Input
                id="reorg-site-url"
                value={siteUrl}
                onChange={(e) => {
                  setSiteUrl(e.target.value);
                  if (fieldError) setFieldError(null);
                }}
                placeholder="https://example.com"
              />
              <p className="text-[11px] text-muted-foreground">
                仅读取公开页面正文，不会修改或存储登录态。
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">补充资料（选填）</span>
                <span className="text-[11px] text-muted-foreground">
                  最多 {MAX_FILES} 份，单份 ≤ 20MB（PDF / Word / MD / TXT）
                </span>
              </div>

              {persistedAssetIds.length > 0 && (
                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-xs">
                  <span className="text-muted-foreground">
                    已关联 {persistedAssetIds.length} 份之前上传的补充资料
                  </span>
                  <button
                    type="button"
                    onClick={() => setPersistedAssetIds([])}
                    className="cursor-pointer text-[11px] text-muted-foreground underline hover:text-foreground"
                  >
                    清空旧关联
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {files.map((f) => (
                  <span
                    key={f.localId}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1 text-xs text-foreground"
                  >
                    <FileText className="size-3.5 text-muted-foreground" />
                    <span className="max-w-[200px] truncate">{f.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setFiles((list) => list.filter((x) => x.localId !== f.localId))
                      }
                      className="cursor-pointer text-muted-foreground hover:text-foreground"
                      aria-label={`移除 ${f.name}`}
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}

                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPT_DOCS}
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    handlePickFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={persistedAssetIds.length + files.length >= MAX_FILES}
                >
                  <Upload className="size-3.5" /> 上传 PDF / 文档
                </Button>
              </div>
            </div>

            {fieldError && (
              <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                <AlertCircle className="size-4 shrink-0" />
                <span>{fieldError}</span>
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" /> 提交中…
                  </>
                ) : (
                  <>
                    <Sparkles className="size-3.5" /> 开始整理
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        ) : phase === "processing" ? (
          <div className="space-y-4">
            <div className="space-y-2.5">
              {progress.map((step) => (
                <div
                  key={step.id}
                  className={cn(
                    "flex items-start gap-3 rounded-xl border px-3.5 py-2.5 text-xs",
                    step.status === "error"
                      ? "border-destructive/30 bg-destructive/5"
                      : "border-border/70 bg-muted/20",
                  )}
                >
                  <span className="mt-0.5 shrink-0">
                    {step.status === "done" ? (
                      <CheckCircle2 className="size-4 text-emerald-600" />
                    ) : step.status === "running" ? (
                      <Loader2 className="size-4 animate-spin text-tide" />
                    ) : step.status === "error" ? (
                      <AlertCircle className="size-4 text-destructive" />
                    ) : (
                      <Circle className="size-4 text-muted-foreground/50" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="font-medium text-foreground">{step.label}</div>
                    {step.detail && (
                      <div className="text-[11px] text-muted-foreground">{step.detail}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {analyzeError ? (
              <div className="space-y-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                <p>{analyzeError}</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="xs" variant="outline" onClick={() => void handleRetryAnalyze()}>
                    <RefreshCw className="size-3.5" /> 重试整理
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setPhase("input")}>
                    返回修改来源
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-center text-xs text-muted-foreground">
                正在自动整理中，通常需要 10～30 秒…
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            {/* 品牌资料文档草稿 */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-foreground">
                  品牌资料文档（{enabledDocIds.size}/{docs.length} 份将写入）
                </h3>
                <span className="text-[11px] text-muted-foreground">
                  会覆盖同名系统文档，不影响手动新建的文档
                </span>
              </div>
              {docs.map((doc) => {
                const checked = enabledDocIds.has(doc.id);
                return (
                  <div
                    key={doc.id}
                    className={cn(
                      "space-y-2 rounded-xl border p-3 transition-opacity",
                      checked ? "border-border bg-background" : "border-border/50 opacity-55",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setEnabledDocIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(doc.id)) next.delete(doc.id);
                              else next.add(doc.id);
                              return next;
                            });
                          }}
                          className="size-3.5 rounded accent-primary"
                        />
                        <span>{doc.title}</span>
                      </label>
                      <Badge variant="secondary" className="text-[10px]">
                        {doc.from}
                      </Badge>
                    </div>
                    {checked && (
                      <textarea
                        rows={4}
                        value={doc.body}
                        onChange={(e) =>
                          setDocs((list) =>
                            list.map((d) => (d.id === doc.id ? { ...d, body: e.target.value } : d)),
                          )
                        }
                        className="w-full rounded-lg border border-input bg-card p-2.5 text-xs leading-relaxed text-foreground outline-none focus-visible:border-ring"
                      />
                    )}
                  </div>
                );
              })}
            </div>

            {/* 账号资料与人设草稿 */}
            {accountPersonas.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-foreground">
                    账号资料与人设（{enabledAccountIds.size}/{accountPersonas.length} 个将写入）
                  </h3>
                  <span className="text-[11px] text-muted-foreground">
                    将同步到「账号资料与人设」子标签
                  </span>
                </div>
                {accountPersonas.map((acc) => {
                  const checked = enabledAccountIds.has(acc.connectionId);
                  return (
                    <div
                      key={acc.connectionId || acc.filename}
                      className={cn(
                        "space-y-2 rounded-xl border p-3 transition-opacity",
                        checked ? "border-border bg-background" : "border-border/50 opacity-55",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setEnabledAccountIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(acc.connectionId)) next.delete(acc.connectionId);
                                else next.add(acc.connectionId);
                                return next;
                              });
                            }}
                            className="size-3.5 rounded accent-primary"
                          />
                          <span>{acc.handle}</span>
                          <Badge variant="outline" className="text-[10px]">
                            {acc.platform}
                          </Badge>
                        </label>
                        <Badge variant="secondary" className="text-[10px]">
                          {acc.from}
                        </Badge>
                      </div>
                      {checked && (
                        <textarea
                          rows={3}
                          value={acc.body}
                          onChange={(e) =>
                            setAccountPersonas((list) =>
                              list.map((a) =>
                                a.connectionId === acc.connectionId
                                  ? { ...a, body: e.target.value }
                                  : a,
                              ),
                            )
                          }
                          className="w-full rounded-lg border border-input bg-card p-2.5 text-xs leading-relaxed text-foreground outline-none focus-visible:border-ring"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 常见问答草稿 */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-foreground">
                  常见问答（{qa.length} 条）
                </h3>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    setQa((list) => [
                      ...list,
                      {
                        localId: `qa-new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        q: "",
                        a: "",
                        from: "手动补充",
                      },
                    ])
                  }
                >
                  <Plus className="size-3" /> 加一条
                </Button>
              </div>
              {qa.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无常见问答，可按需添加。</p>
              ) : (
                <div className="space-y-2">
                  {qa.map((item) => (
                    <div
                      key={item.localId}
                      className="space-y-1.5 rounded-xl border border-border/70 bg-background p-2.5"
                    >
                      <div className="flex items-center gap-2">
                        <Input
                          value={item.q}
                          onChange={(e) =>
                            setQa((list) =>
                              list.map((x) =>
                                x.localId === item.localId ? { ...x, q: e.target.value } : x,
                              ),
                            )
                          }
                          placeholder="客户常问的问题"
                          className="h-8 text-xs"
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="shrink-0 text-muted-foreground hover:text-destructive"
                          onClick={() =>
                            setQa((list) => list.filter((x) => x.localId !== item.localId))
                          }
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                      <textarea
                        rows={2}
                        value={item.a}
                        onChange={(e) =>
                          setQa((list) =>
                            list.map((x) =>
                              x.localId === item.localId ? { ...x, a: e.target.value } : x,
                            ),
                          )
                        }
                        placeholder="建议回复口径"
                        className="w-full rounded-lg border border-input bg-card p-2 text-xs text-foreground outline-none focus-visible:border-ring"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 待确认项 */}
            {questions.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-foreground">待确认项（选填）</h3>
                {questions.map((q) => (
                  <div
                    key={q.id}
                    className="space-y-1.5 rounded-xl border border-border/70 bg-muted/20 p-3"
                  >
                    <p className="text-xs font-medium text-foreground">{q.q}</p>
                    <p className="text-[11px] text-muted-foreground">{q.why}</p>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {q.opts.map((opt) => {
                        const picked = answers[q.id] === opt;
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() =>
                              setAnswers((prev) => ({
                                ...prev,
                                [q.id]: picked ? "" : opt,
                              }))
                            }
                            className={cn(
                              "cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] transition-colors",
                              picked
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-border bg-card text-foreground hover:bg-muted",
                            )}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPhase("input")}>
                返回修改来源
              </Button>
              <Button type="button" disabled={confirming} onClick={() => void handleConfirm()}>
                {confirming ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" /> 保存中…
                  </>
                ) : (
                  <>
                    <Check className="size-3.5" /> 确认并更新知识库
                  </>
                )}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
