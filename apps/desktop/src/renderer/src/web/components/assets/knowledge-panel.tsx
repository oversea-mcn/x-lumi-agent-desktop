import {
  BookOpen,
  FileText,
  Loader2,
  Lock,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { BrandReorganizeModal } from "@/components/assets/brand-reorganize-modal";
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
  connectionsApi,
  type KnowledgeDocItem,
  knowledgeApi,
  type SocialConnection,
} from "@/lib/api";
import { cn } from "@/lib/utils";

const AREA_TABS: { id: "brand" | "account"; label: string }[] = [
  { id: "brand", label: "品牌共享" },
  { id: "account", label: "账号资料与人设" },
];

export interface KnowledgePanelHandle {
  openReorganize: () => void;
  openCreate: () => void;
  triggerUploadFile: () => void;
}

export interface KnowledgePanelProps {
  identity: Caller;
  workspaceId: string;
  workspaceName: string | null;
  canWrite: boolean;
  onCountChange?: (count: number) => void;
  onUploadingChange?: (uploading: boolean) => void;
  onToast: (msg: string) => void;
}

function slugifyAccount(platform: string, handle: string): string {
  const raw = `${platform}-${handle}`
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `account-${raw || "persona"}`;
}

function slugifyFilename(name: string): string {
  const base = name.replace(/\.[^.]+$/, "");
  const ascii = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (ascii && !ascii.startsWith("platform-")) return ascii.slice(0, 48);
  return `doc-${Date.now().toString(36)}`;
}

function formatKbBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const KnowledgePanel = forwardRef<KnowledgePanelHandle, KnowledgePanelProps>(
  function KnowledgePanel(
    { identity, workspaceId, workspaceName, canWrite, onCountChange, onUploadingChange, onToast },
    ref,
  ) {
    const [docs, setDocs] = useState<KnowledgeDocItem[]>([]);
    const [boundAccounts, setBoundAccounts] = useState<SocialConnection[]>([]);
    const [loading, setLoading] = useState(true);
    const [area, setArea] = useState<"brand" | "account">("brand");
    const [query, setQuery] = useState("");
    const [activeFilename, setActiveFilename] = useState<string | null>(null);
    const [draftContent, setDraftContent] = useState("");
    const [saving, setSaving] = useState(false);
    const [extracting, setExtracting] = useState(false);

    // 重新整理品牌资料弹窗
    const [reorgOpen, setReorgOpen] = useState(false);

    // 新建文档弹窗（支持品牌共享 & 账号人设）
    const [createOpen, setCreateOpen] = useState(false);
    const [createArea, setCreateArea] = useState<"brand" | "account">("brand");
    const [newFilename, setNewFilename] = useState("");
    const [newTitle, setNewTitle] = useState("");
    const [newContent, setNewContent] = useState("");
    const [creating, setCreating] = useState(false);

    // 删除确认弹窗
    const [deleteTarget, setDeleteTarget] = useState<KnowledgeDocItem | null>(null);
    const [deleting, setDeleting] = useState(false);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const wsGenRef = useRef(0);

    const loadDocs = useCallback(async () => {
      const gen = wsGenRef.current;
      const targetWs = workspaceId;
      setLoading(true);
      try {
        const [list, connPayload] = await Promise.all([
          knowledgeApi.list(identity, targetWs),
          connectionsApi.listForWorkspace(identity, targetWs).catch(() => ({
            connections: [] as SocialConnection[],
            pool: [] as SocialConnection[],
          })),
        ]);
        if (wsGenRef.current !== gen) return;
        setDocs(list);
        setBoundAccounts(connPayload.connections);
        // 仅统计可见文档（品牌共享 + 账号资料与人设，不包含已隐藏的平台只读规则）
        const visibleCount = list.filter((d) => d.area === "brand" || d.area === "account").length;
        onCountChange?.(visibleCount);
      } catch (err) {
        if (wsGenRef.current !== gen) return;
        onToast(err instanceof Error ? err.message : "读取知识库失败");
      } finally {
        if (wsGenRef.current === gen) setLoading(false);
      }
    }, [identity, workspaceId, onCountChange, onToast]);

    useEffect(() => {
      wsGenRef.current += 1;
      setArea("brand");
      setQuery("");
      setActiveFilename(null);
      setDraftContent("");
      setCreateOpen(false);
      setDeleteTarget(null);
      setReorgOpen(false);
      setSaving(false);
      setCreating(false);
      setDeleting(false);
      setExtracting(false);
      onUploadingChange?.(false);
      void loadDocs();
      return () => {
        wsGenRef.current += 1;
        onUploadingChange?.(false);
      };
    }, [loadDocs, onUploadingChange]);

    const areaCounts = useMemo(
      () => ({
        brand: docs.filter((d) => d.area === "brand").length,
        account: docs.filter((d) => d.area === "account").length,
      }),
      [docs],
    );

    const areaDocs = useMemo(() => docs.filter((d) => d.area === area), [docs, area]);

    const filteredDocs = useMemo(() => {
      const q = query.trim().toLowerCase();
      if (!q) return areaDocs;
      return areaDocs.filter((d) =>
        `${d.title} ${d.scope ?? ""} ${d.summary ?? ""} ${d.filename}`.toLowerCase().includes(q),
      );
    }, [areaDocs, query]);

    const activeDoc = useMemo(
      () =>
        areaDocs.find((d) => d.filename === activeFilename) ??
        filteredDocs[0] ??
        areaDocs[0] ??
        null,
      [areaDocs, filteredDocs, activeFilename],
    );

    useEffect(() => {
      if (activeDoc) {
        setActiveFilename(activeDoc.filename);
        setDraftContent(activeDoc.content);
      } else {
        setActiveFilename(null);
        setDraftContent("");
      }
    }, [activeDoc]);

    const dirty = Boolean(activeDoc && !activeDoc.readonly && draftContent !== activeDoc.content);

    const openCreateBrandDoc = useCallback(() => {
      setCreateArea("brand");
      setNewTitle("");
      setNewFilename("");
      setNewContent("");
      setCreateOpen(true);
    }, []);

    const openCreateAccountPersona = useCallback((conn?: SocialConnection) => {
      setCreateArea("account");
      if (conn) {
        const handle = conn.username || conn.displayName || conn.alias || conn.platform;
        const label = handle.startsWith("@") ? handle : `@${handle}`;
        setNewTitle(`${label} 账号人设与发布偏好`);
        setNewFilename(slugifyAccount(conn.platform, handle));
        setNewContent(
          `> 账号：${label} (${conn.platform})\n\n## 目标市场与语言\n\n## 说话语气与内容偏好\n\n## 发布习惯与评论引导\n`,
        );
      } else {
        setNewTitle("");
        setNewFilename("account-");
        setNewContent(
          "> 账号：@示例账号\n\n## 目标市场与语言\n\n## 说话语气与内容偏好\n\n## 发布习惯与评论引导\n",
        );
      }
      setCreateOpen(true);
    }, []);

    const handleUploadExtract = async (file: File) => {
      if (extracting) return;
      const gen = wsGenRef.current;
      const targetWs = workspaceId;
      const targetArea = area;
      setExtracting(true);
      onUploadingChange?.(true);
      try {
        const extracted = await knowledgeApi.extractFile(identity, targetWs, file);
        if (wsGenRef.current !== gen) return;
        const text = extracted.text.trim();
        if (!text) {
          onToast(extracted.error ?? "没能从文件里提取到正文，请换成可复制文字的文档");
          return;
        }
        const baseTitle = file.name.replace(/\.[^.]+$/, "").trim() || file.name;
        const baseSlug = slugifyFilename(file.name);
        const prefixedSlug =
          targetArea === "account" && !baseSlug.startsWith("account-")
            ? `account-${baseSlug}`
            : baseSlug;
        const existingNames = new Set(docs.map((d) => d.filename.toLowerCase()));
        let uniqueSlug = prefixedSlug;
        let suffix = 2;
        while (existingNames.has(`${uniqueSlug}.md`.toLowerCase())) {
          uniqueSlug = `${prefixedSlug}-${suffix}`;
          suffix += 1;
        }
        setCreateArea(targetArea);
        setNewTitle(baseTitle);
        setNewFilename(uniqueSlug);
        setNewContent(text);
        setCreateOpen(true);
        onToast("已解析文件内容，确认后保存即可入库");
      } catch (err) {
        if (wsGenRef.current !== gen) return;
        onToast(err instanceof Error ? err.message : "解析文件失败");
      } finally {
        if (wsGenRef.current === gen) {
          setExtracting(false);
          onUploadingChange?.(false);
        }
      }
    };

    useImperativeHandle(
      ref,
      () => ({
        openReorganize: () => setReorgOpen(true),
        openCreate: () => {
          if (area === "account") openCreateAccountPersona();
          else openCreateBrandDoc();
        },
        triggerUploadFile: () => {
          if (!extracting) fileInputRef.current?.click();
        },
      }),
      [area, extracting, openCreateAccountPersona, openCreateBrandDoc],
    );

    const handleSave = async () => {
      if (!activeDoc || activeDoc.readonly || !draftContent.trim() || saving) return;
      const gen = wsGenRef.current;
      const targetWs = workspaceId;
      const targetFilename = activeDoc.filename;
      setSaving(true);
      try {
        await knowledgeApi.save(identity, targetWs, targetFilename, draftContent);
        if (wsGenRef.current !== gen) return;
        onToast("已保存，下一轮对话自动生效");
        await loadDocs();
      } catch (err) {
        if (wsGenRef.current !== gen) return;
        onToast(err instanceof Error ? err.message : "保存失败");
      } finally {
        if (wsGenRef.current === gen) setSaving(false);
      }
    };

    const handleCreate = async (e: React.FormEvent) => {
      e.preventDefault();
      if (creating) return;
      let rawName = newFilename.trim().replace(/\.md$/i, "");
      if (createArea === "account" && !rawName.startsWith("account-")) {
        rawName = `account-${rawName}`;
      }
      const safeSlug = rawName
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (
        !safeSlug ||
        (createArea === "account" && (safeSlug === "account" || safeSlug === "account-"))
      ) {
        onToast(
          createArea === "account"
            ? "请填写账号人设标识，例如 account-ig-us"
            : "请填写英文或数字标识，例如 product-specs",
        );
        return;
      }
      if (safeSlug.startsWith("platform-")) {
        onToast("该前缀为系统保留，请换一个文档标识");
        return;
      }
      const filename = `${safeSlug}.md`;
      if (docs.some((d) => d.filename.toLowerCase() === filename.toLowerCase())) {
        onToast("已有同名文档，请换一个文档标识避免覆盖原文档");
        return;
      }
      const body = newTitle.trim()
        ? `# ${newTitle.trim()}\n\n${newContent.trim()}\n`
        : newContent.trim();
      if (!body) {
        onToast("请填写文档内容");
        return;
      }
      const gen = wsGenRef.current;
      const targetWs = workspaceId;
      setCreating(true);
      try {
        await knowledgeApi.save(identity, targetWs, filename, body);
        if (wsGenRef.current !== gen) return;
        setCreateOpen(false);
        setNewFilename("");
        setNewTitle("");
        setNewContent("");
        setArea(createArea);
        setActiveFilename(filename);
        await loadDocs();
        onToast(createArea === "account" ? "已新建账号人设文档" : "已新增品牌知识文档");
      } catch (err) {
        if (wsGenRef.current !== gen) return;
        onToast(err instanceof Error ? err.message : "创建文档失败");
      } finally {
        if (wsGenRef.current === gen) setCreating(false);
      }
    };

    const handleDelete = async () => {
      if (!deleteTarget || deleteTarget.readonly || deleting) return;
      const gen = wsGenRef.current;
      const targetWs = workspaceId;
      const targetFilename = deleteTarget.filename;
      setDeleting(true);
      try {
        await knowledgeApi.remove(identity, targetWs, targetFilename);
        if (wsGenRef.current !== gen) return;
        setDeleteTarget(null);
        onToast("已删除知识文档");
        await loadDocs();
      } catch (err) {
        if (wsGenRef.current !== gen) return;
        onToast(err instanceof Error ? err.message : "删除失败");
      } finally {
        if (wsGenRef.current === gen) setDeleting(false);
      }
    };

    // 已绑定社媒账号中，尚未建立对应人设文档的账号列表
    const accountsWithoutPersona = useMemo(() => {
      const existingAccountFiles = new Set(
        docs.filter((d) => d.area === "account").map((d) => d.filename.toLowerCase()),
      );
      return boundAccounts.filter((c) => {
        const handle = c.username || c.displayName || c.alias || c.platform;
        const expected = `${slugifyAccount(c.platform, handle)}.md`;
        return !existingAccountFiles.has(expected);
      });
    }, [boundAccounts, docs]);

    if (loading) {
      return (
        <div className="flex min-h-[540px] items-center justify-center gap-2 rounded-xl border border-border/80 bg-card text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin text-tide" /> 正在读取品牌知识库…
        </div>
      );
    }

    return (
      <div className="space-y-3">
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.doc,.docx,.md,.markdown,.txt,.csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void handleUploadExtract(file);
          }}
        />

        {/* 子分类栏：品牌共享 / 账号资料与人设 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs">
            {AREA_TABS.map((t) => {
              const active = area === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setArea(t.id)}
                  className={cn(
                    "cursor-pointer rounded-md px-3 py-1 transition-colors",
                    active
                      ? "bg-card font-medium text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t.label}
                  <span className="ml-1.5 font-mono text-[11px] opacity-65 tabular-nums">
                    {areaCounts[t.id]}
                  </span>
                </button>
              );
            })}
          </div>
          {extracting && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin text-tide" />
              正在解析上传文件…
            </span>
          )}
        </div>

        {/* 账号人设快捷建档提示（当空间已绑定社媒账号且尚未建人设时显示） */}
        {area === "account" && canWrite && accountsWithoutPersona.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2 text-xs">
            <span className="text-muted-foreground">快捷为已绑定账号建档：</span>
            {accountsWithoutPersona.slice(0, 6).map((conn) => (
              <Button
                key={conn.connectionId}
                size="xs"
                variant="outline"
                onClick={() => openCreateAccountPersona(conn)}
              >
                <UserRound className="size-3" />{" "}
                {conn.username || conn.displayName || conn.alias || conn.platform} ({conn.platform})
              </Button>
            ))}
          </div>
        )}

        {areaDocs.length === 0 ? (
          area === "brand" ? (
            <div className="flex min-h-[460px] flex-col items-center justify-center gap-3 rounded-xl border border-border/80 bg-card px-6 py-16 text-center">
              <span className="grid size-11 place-items-center rounded-2xl bg-tide-soft text-tide">
                <BookOpen className="size-5" />
              </span>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-foreground">
                  「{workspaceName ?? "当前工作区"}」还没有品牌共享文档
                </p>
                <p className="max-w-md text-xs text-muted-foreground">
                  提供官网或补充文档后，Lumi
                  会自动整理「品牌定位」「品牌口径」「评论与私信口径」「常见问答」并沉淀在这里，随时可编辑。
                </p>
              </div>
              {canWrite && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <Button size="sm" onClick={() => setReorgOpen(true)}>
                    <Sparkles className="size-3.5" /> 自动整理品牌资料
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={extracting}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload className="size-3.5" /> 上传文件
                  </Button>
                  <Button size="sm" variant="outline" onClick={openCreateBrandDoc}>
                    <Plus className="size-3.5" /> 手动新建文档
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex min-h-[460px] flex-col items-center justify-center gap-3 rounded-xl border border-border/80 bg-card px-6 py-16 text-center">
              <span className="grid size-11 place-items-center rounded-2xl bg-tide-soft text-tide">
                <UserRound className="size-5" />
              </span>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-foreground">还没有账号资料与人设文档</p>
                <p className="max-w-md text-xs text-muted-foreground">
                  为不同市场或平台的社媒账号单独记录语言、说话语气和发布偏好，Lumi
                  写文案和回评论时会自动按账号人设区分。
                </p>
              </div>
              {canWrite && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <Button size="sm" onClick={() => openCreateAccountPersona()}>
                    <Plus className="size-3.5" /> 新建账号人设
                  </Button>
                </div>
              )}
            </div>
          )
        ) : (
          /* 双栏无边框白纸画布（对齐原型 AssetsView 知识库） */
          <div className="grid min-h-[540px] overflow-hidden rounded-xl border border-border/80 bg-card md:grid-cols-[248px_minmax(0,1fr)]">
            <aside className="flex min-w-0 flex-col border-b border-border/60 bg-muted/25 p-2.5 md:border-r md:border-b-0">
              <div className="relative mb-2.5">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索知识文档…"
                  className="h-8 w-full rounded-lg border border-border/80 bg-card pr-7 pl-8 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-foreground/30"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="清空搜索"
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>

              <div className="max-h-64 flex-1 space-y-0.5 overflow-y-auto p-px md:max-h-[max(470px,calc(100dvh-230px))]">
                {filteredDocs.map((d) => {
                  const selected = d.filename === activeDoc?.filename;
                  const displayTitle =
                    d.area === "account" && d.scope && d.title === "账号人设与发布偏好"
                      ? `${d.scope} · 人设`
                      : d.title;
                  return (
                    <button
                      key={d.filename}
                      type="button"
                      title={displayTitle}
                      aria-current={selected ? "true" : undefined}
                      onClick={() => {
                        setActiveFilename(d.filename);
                        setDraftContent(d.content);
                      }}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] transition-colors",
                        selected
                          ? "bg-card font-medium text-foreground shadow-2xs ring-1 ring-border/70"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      )}
                    >
                      <FileText className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{displayTitle}</span>
                      {d.readonly && (
                        <Lock aria-label="只读" className="size-3 shrink-0 opacity-70" />
                      )}
                    </button>
                  );
                })}
                {filteredDocs.length === 0 && (
                  <p className="px-2 py-8 text-center text-xs text-muted-foreground">
                    没有找到匹配的文档
                  </p>
                )}
              </div>
            </aside>

            {/* 右侧无边框纯白文档画布 */}
            {activeDoc ? (
              <div className="flex min-w-0 flex-col bg-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-6 py-2.5">
                  <span className="truncate text-xs text-muted-foreground">
                    {activeDoc.readonly ? "系统维护 · 只读" : activeDoc.origin}
                    {activeDoc.scope ? ` · ${activeDoc.scope}` : ""}
                    {` · ${activeDoc.filename}`}
                    {` · ${formatKbBytes(activeDoc.bytes)}`}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {dirty && <span className="text-xs text-muted-foreground">未保存更改</span>}
                    {canWrite && !activeDoc.readonly && (
                      <>
                        <Button
                          size="xs"
                          variant="ghost"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => setDeleteTarget(activeDoc)}
                        >
                          <Trash2 className="size-3.5" /> 删除
                        </Button>
                        <Button
                          size="xs"
                          disabled={!dirty || saving}
                          onClick={() => void handleSave()}
                        >
                          {saving ? (
                            <>
                              <Loader2 className="size-3.5 animate-spin" /> 保存中…
                            </>
                          ) : (
                            "保存"
                          )}
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto px-8 py-6">
                  <div className="max-w-[740px]">
                    <h2 className="text-[22px] font-semibold tracking-tight break-all text-foreground">
                      {activeDoc.title}
                    </h2>
                    {activeDoc.summary && (
                      <p className="mt-1.5 text-[13px] text-muted-foreground">
                        {activeDoc.summary}
                      </p>
                    )}

                    <div className="mt-6">
                      {activeDoc.readonly ? (
                        <div className="whitespace-pre-wrap text-[14px] leading-[1.85] text-foreground/90">
                          {activeDoc.content}
                        </div>
                      ) : (
                        <textarea
                          readOnly={!canWrite}
                          value={draftContent}
                          onChange={(e) => setDraftContent(e.target.value)}
                          aria-label="文档正文"
                          placeholder="输入正文…"
                          className="min-h-[360px] w-full resize-none border-0 bg-transparent p-0 text-[14px] leading-[1.85] text-foreground outline-none placeholder:text-muted-foreground/60 focus:ring-0"
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid place-items-center text-sm text-muted-foreground">
                选择左侧文档查看或编辑
              </div>
            )}
          </div>
        )}

        {/* 重新整理品牌资料弹窗（原地完成，无需跳回完整引导流程） */}
        <BrandReorganizeModal
          open={reorgOpen}
          onOpenChange={setReorgOpen}
          identity={identity}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          onCompleted={() => void loadDocs()}
          onToast={onToast}
        />

        {/* 新建文档弹窗 */}
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {createArea === "account" ? "新建账号人设文档" : "新建品牌知识文档"}
              </DialogTitle>
              <DialogDescription>
                {createArea === "account"
                  ? "记录单个社媒账号的受众市场、语气与发布习惯，保存后 Lumi 针对该账号出稿会自动遵循。"
                  : "保存为工作区知识文档，Lumi 后续写内容与回评论会自动参考。"}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={(e) => void handleCreate(e)} className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="kb-new-title" className="text-xs font-medium text-foreground">
                  文档标题
                </label>
                <Input
                  id="kb-new-title"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder={
                    createArea === "account"
                      ? "例如：@brand.us 账号人设与发布偏好"
                      : "例如：产品卖点与价格表"
                  }
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="kb-new-filename" className="text-xs font-medium text-foreground">
                  文档标识（英文或数字）
                </label>
                <Input
                  id="kb-new-filename"
                  value={newFilename}
                  onChange={(e) => setNewFilename(e.target.value)}
                  placeholder={
                    createArea === "account" ? "例如：account-ig-us" : "例如：product-pricing"
                  }
                  className="font-mono"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="kb-new-content" className="text-xs font-medium text-foreground">
                  正文内容
                </label>
                <textarea
                  id="kb-new-content"
                  rows={7}
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="写下需要 Lumi 记住的品牌事实、账号风格或红线…"
                  className="w-full rounded-lg border border-input bg-background p-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                  取消
                </Button>
                <Button type="submit" disabled={creating}>
                  {creating ? "保存中…" : "保存文档"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* 删除确认弹窗 */}
        <Dialog
          open={Boolean(deleteTarget)}
          onOpenChange={(open) => {
            if (!open && !deleting) setDeleteTarget(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>删除知识文档</DialogTitle>
              <DialogDescription>
                确定删除「{deleteTarget?.title}」（{deleteTarget?.filename}
                ）吗？删除后下一轮对话将不再加载这份文档。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={deleting}
                onClick={() => void handleDelete()}
              >
                {deleting ? "删除中…" : "确认删除"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  },
);
