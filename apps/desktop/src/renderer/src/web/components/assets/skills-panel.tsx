import { Loader2, Pencil, Power, Search, Sparkles, Trash2, Upload, Zap } from "lucide-react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { clearSlashSkillsCache } from "@/components/chat/slash-skill-picker";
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
import { type BuiltinSkillInfo, type Caller, skillsApi, type WorkspaceSkillInfo } from "@/lib/api";

export interface SkillsPanelHandle {
  openCreate: () => void;
  refresh: () => void;
}

type UnifiedSkill = WorkspaceSkillInfo | BuiltinSkillInfo;
type OriginFilter = "all" | "custom" | "builtin";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

/** 导入本地 SKILL.md 时自动解析 YAML frontmatter 中的 name/description，并剥离头部 --- 块。 */
function parseImportedSkillMd(
  raw: string,
  filename: string,
): { slug: string; title: string; description: string; body: string } {
  const cleaned = raw.replace(/^\uFEFF/, "");
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(cleaned);
  let slug = "";
  let description = "";
  let body = cleaned.trim();
  if (fmMatch) {
    const fm = fmMatch[1] ?? "";
    body = (fmMatch[2] ?? "").trim();
    const nameMatch = /^name:\s*(.+)$/m.exec(fm);
    if (nameMatch?.[1]) {
      slug = nameMatch[1].trim().replace(/^["']|["']$/g, "");
    }
    const descMatch = /^description:\s*(.+)$/m.exec(fm);
    if (descMatch?.[1]) {
      description = descMatch[1].trim().replace(/^["']|["']$/g, "");
    }
  }
  const headingMatch = /^#\s+(.+)$/m.exec(body);
  const baseName = filename
    .replace(/\.md$/i, "")
    .replace(/[^a-z0-9_-]+/gi, "_")
    .toLowerCase();
  const title = headingMatch?.[1]?.trim() || slug || baseName;
  if (!slug && SLUG_RE.test(baseName)) slug = baseName;
  return { slug, title: title.slice(0, 60), description: description.slice(0, 240), body };
}

export const SkillsPanel = forwardRef<
  SkillsPanelHandle,
  {
    identity: Caller;
    workspaceId: string;
    canWrite: boolean;
    onCountChange?: (count: number) => void;
    onUsePrompt: (prompt: string) => void;
    onToast: (msg: string) => void;
  }
>(function SkillsPanel(
  { identity, workspaceId, canWrite, onCountChange, onUsePrompt, onToast },
  ref,
) {
  const [custom, setCustom] = useState<WorkspaceSkillInfo[]>([]);
  const [builtin, setBuiltin] = useState<BuiltinSkillInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [originFilter, setOriginFilter] = useState<OriginFilter>("all");
  const [query, setQuery] = useState("");

  const [previewSkill, setPreviewSkill] = useState<UnifiedSkill | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [formSlug, setFormSlug] = useState("");
  const [formTitle, setFormTitle] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formBody, setFormBody] = useState("");
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<WorkspaceSkillInfo | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [togglingSlug, setTogglingSlug] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const wsGenRef = useRef(0);

  const loadSkills = useCallback(async () => {
    const gen = wsGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await skillsApi.list(identity);
      if (wsGenRef.current !== gen) return;
      setCustom(data.custom);
      setBuiltin(data.builtin);
      onCountChange?.(data.custom.length + data.builtin.length);
    } catch (err) {
      if (wsGenRef.current !== gen) return;
      setError(err instanceof Error ? err.message : "技能列表加载失败");
    } finally {
      if (wsGenRef.current === gen) setLoading(false);
    }
  }, [identity, onCountChange]);

  useEffect(() => {
    void workspaceId;
    wsGenRef.current += 1;
    setPreviewSkill(null);
    setEditorOpen(false);
    setEditingSlug(null);
    setDeleteTarget(null);
    setSaving(false);
    setDeleting(false);
    setTogglingSlug(null);
    setOriginFilter("all");
    setQuery("");
    void loadSkills();
    return () => {
      wsGenRef.current += 1;
    };
  }, [workspaceId, loadSkills]);

  const openCreate = useCallback(() => {
    setEditingSlug(null);
    setFormSlug("");
    setFormTitle("");
    setFormDesc("");
    setFormBody("");
    setEditorOpen(true);
  }, []);

  const openEdit = useCallback((sk: WorkspaceSkillInfo) => {
    setPreviewSkill(null);
    setEditingSlug(sk.slug);
    setFormSlug(sk.slug);
    setFormTitle(sk.title);
    setFormDesc(sk.description);
    setFormBody(sk.body);
    setEditorOpen(true);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      openCreate,
      refresh: () => void loadSkills(),
    }),
    [openCreate, loadSkills],
  );

  const allSkills = useMemo<UnifiedSkill[]>(() => [...custom, ...builtin], [custom, builtin]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allSkills.filter((sk) => {
      if (originFilter !== "all" && sk.origin !== originFilter) return false;
      if (!q) return true;
      return (
        sk.title.toLowerCase().includes(q) ||
        sk.slug.toLowerCase().includes(q) ||
        sk.description.toLowerCase().includes(q)
      );
    });
  }, [allSkills, originFilter, query]);

  const handleSave = async () => {
    const slug = formSlug.trim();
    const title = formTitle.trim();
    const description = formDesc.trim();
    const body = formBody.trim();
    if (!editingSlug && !SLUG_RE.test(slug)) {
      onToast("英文标识须以小写字母或数字开头，长度 2~40，仅支持小写字母、数字、下划线和连字符");
      return;
    }
    if (!title || !description || !body) {
      onToast("请把名称、简介和步骤正文填完整");
      return;
    }
    setSaving(true);
    try {
      if (editingSlug) {
        await skillsApi.update(identity, editingSlug, {
          title,
          description,
          body,
        });
        onToast(`已更新技能「${title}」，全租户所有空间下一回合生效`);
      } else {
        await skillsApi.save(identity, {
          slug,
          title,
          description,
          body,
          enabled: true,
        });
        onToast(`已创建技能「${title}」，全租户所有空间下一回合就能调用`);
      }
      clearSlashSkillsCache();
      setEditorOpen(false);
      await loadSkills();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "保存技能失败");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (sk: WorkspaceSkillInfo) => {
    setTogglingSlug(sk.slug);
    try {
      const { skill } = await skillsApi.update(identity, sk.slug, {
        enabled: !sk.enabled,
      });
      clearSlashSkillsCache();
      setCustom((prev) => prev.map((x) => (x.slug === skill.slug ? skill : x)));
      if (previewSkill?.origin === "custom" && previewSkill.slug === skill.slug) {
        setPreviewSkill(skill);
      }
      onToast(skill.enabled ? `已启用技能「${skill.title}」` : `已停用技能「${skill.title}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "切换状态失败");
    } finally {
      setTogglingSlug(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await skillsApi.remove(identity, deleteTarget.slug);
      clearSlashSkillsCache();
      onToast(`已删除技能「${deleteTarget.title}」`);
      setDeleteTarget(null);
      setPreviewSkill(null);
      await loadSkills();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "删除技能失败");
    } finally {
      setDeleting(false);
    }
  };

  const handleImportFile = async (file: File) => {
    const text = await file.text();
    const parsed = parseImportedSkillMd(text, file.name);
    if (!editingSlug && parsed.slug) setFormSlug(parsed.slug);
    if (parsed.title) setFormTitle(parsed.title);
    if (parsed.description) setFormDesc(parsed.description);
    setFormBody(parsed.body);
    onToast(`已导入 ${file.name}，检查后保存即可生效`);
  };

  const invokePromptFor = (sk: UnifiedSkill) => `请使用技能「${sk.title}」(/${sk.slug})：`;

  return (
    <div className="space-y-4">
      {/* 筛选与搜索条（对齐原型精简布局） */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          {(
            [
              { id: "all", label: "全部", count: allSkills.length },
              { id: "custom", label: "自定义", count: custom.length },
              { id: "builtin", label: "内置", count: builtin.length },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setOriginFilter(item.id)}
              className={`cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                originFilter === item.id
                  ? "bg-foreground text-background"
                  : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              {item.label}
              <span className="ml-1 tabular-nums opacity-75">{item.count}</span>
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索技能名称或用途…"
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      {error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-6 text-center text-xs text-destructive">
          {error}
        </div>
      ) : loading ? (
        <div className="flex min-h-[260px] items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在加载技能…
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex min-h-[280px] flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-border/80 bg-card/50 px-6 py-12 text-center">
          <Zap className="size-6 text-muted-foreground/60" />
          <p className="text-sm font-medium text-foreground">
            {originFilter === "custom" ? "还没有自定义技能" : "没有匹配的技能"}
          </p>
          <p className="max-w-sm text-xs text-muted-foreground">
            把重复使用的视频复刻、选题策划或文案流程存成技能，下回合直接用名字就能让 Lumi
            按步骤执行。
          </p>
          {canWrite && (
            <div className="mt-1 flex items-center gap-2">
              <Button size="sm" onClick={openCreate}>
                新建技能
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onUsePrompt("帮我创建一个新技能：")}
              >
                <Sparkles className="size-3.5" />
                在对话里让 Lumi 帮我建
              </Button>
            </div>
          )}
        </div>
      ) : (
        /* 平铺卡片网格（对齐原型 AssetsView.tsx:1279-1333） */
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((sk) => {
            const isCustom = sk.origin === "custom";
            const isDisabled = isCustom && !sk.enabled;
            return (
              <article
                key={`${sk.origin}:${sk.slug}`}
                className={`flex flex-col gap-2.5 rounded-xl border border-border/80 bg-card p-4 transition-all hover:border-foreground/20 hover:shadow-xs ${
                  isDisabled ? "opacity-60" : ""
                }`}
              >
                <button
                  type="button"
                  onClick={() => setPreviewSkill(sk)}
                  className="flex cursor-pointer flex-col gap-2.5 text-left"
                >
                  <div className="flex w-full items-center gap-2">
                    <span className="truncate text-[14px] font-semibold text-foreground">
                      {sk.title}
                    </span>
                    <code className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                      /{sk.slug}
                    </code>
                    <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                      {isCustom ? (isDisabled ? "已停用" : "自定义") : "内置"}
                    </span>
                  </div>

                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {sk.description}
                  </p>
                </button>

                <div className="mt-auto flex items-center justify-between gap-2 pt-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="truncate rounded-full bg-muted/80 px-2 py-0.5 text-[11px] text-muted-foreground">
                      {isCustom ? `全租户共享 · v${sk.version}` : "平台内置"}
                    </span>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    className="shrink-0"
                    disabled={isDisabled}
                    onClick={() => onUsePrompt(invokePromptFor(sk))}
                  >
                    用这个技能
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* 技能详情预览弹窗（对齐原型 AssetsView.tsx:1338-1380） */}
      <Dialog open={Boolean(previewSkill)} onOpenChange={(o) => !o && setPreviewSkill(null)}>
        {previewSkill && (
          <DialogContent className="sm:max-w-[580px]">
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                <span>{previewSkill.title}</span>
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-normal text-muted-foreground">
                  /{previewSkill.slug}
                </code>
                <Badge variant="secondary">
                  {previewSkill.origin === "custom"
                    ? previewSkill.enabled
                      ? `自定义 · v${previewSkill.version}`
                      : "已停用"
                    : "内置"}
                </Badge>
              </DialogTitle>
              <DialogDescription>{previewSkill.description}</DialogDescription>
            </DialogHeader>

            <div className="space-y-3 text-[13px]">
              <div>
                <div className="mb-1.5 text-xs font-medium text-muted-foreground">执行步骤</div>
                <pre className="max-h-[320px] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-muted/35 p-3 font-sans text-xs leading-relaxed text-foreground">
                  {previewSkill.body}
                </pre>
              </div>
              <div className="text-xs text-muted-foreground">
                怎么用：在对话中直接输入{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  /{previewSkill.slug}
                </code>{" "}
                或说「用 {previewSkill.title}」。
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
              <Button
                size="sm"
                disabled={previewSkill.origin === "custom" && !previewSkill.enabled}
                onClick={() => {
                  const p = invokePromptFor(previewSkill);
                  setPreviewSkill(null);
                  onUsePrompt(p);
                }}
              >
                用这个技能
              </Button>
              {previewSkill.origin === "custom" ? (
                canWrite && (
                  <div className="ml-auto flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={togglingSlug === previewSkill.slug}
                      onClick={() => void handleToggleEnabled(previewSkill)}
                    >
                      <Power className="size-3.5" />
                      {previewSkill.enabled ? "停用" : "启用"}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => openEdit(previewSkill)}>
                      <Pencil className="size-3.5" />
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-destructive hover:text-destructive"
                      onClick={() => setDeleteTarget(previewSkill)}
                    >
                      <Trash2 className="size-3.5" />
                      删除
                    </Button>
                  </div>
                )
              ) : (
                <span className="ml-auto text-xs text-muted-foreground">内置技能不能删</span>
              )}
            </div>
          </DialogContent>
        )}
      </Dialog>

      {/* 新建 / 编辑技能弹窗 */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="sm:max-w-[600px]">
          <DialogHeader>
            <DialogTitle>{editingSlug ? "编辑技能" : "新建自定义技能"}</DialogTitle>
            <DialogDescription>
              填写流程名称、触发说明与具体步骤，保存后下一回合起全租户所有品牌空间生效。
            </DialogDescription>
          </DialogHeader>

          <input
            ref={importInputRef}
            type="file"
            accept=".md,text/markdown,text/plain"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void handleImportFile(file);
            }}
          />

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                已有 Markdown 流程文档？可直接导入自动填充。
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => importInputRef.current?.click()}
              >
                <Upload className="size-3" />
                导入 .md 文件
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="skill-title" className="text-xs font-medium text-foreground">
                  技能名称 <span className="text-destructive">*</span>
                </label>
                <Input
                  id="skill-title"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="例如：爆款视频繁体复刻"
                  maxLength={60}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="skill-slug" className="text-xs font-medium text-foreground">
                  英文标识 <span className="text-destructive">*</span>
                </label>
                <Input
                  id="skill-slug"
                  value={formSlug}
                  onChange={(e) => setFormSlug(e.target.value.toLowerCase())}
                  placeholder="例如：video_remake_tw"
                  disabled={Boolean(editingSlug)}
                  maxLength={40}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="skill-desc" className="text-xs font-medium text-foreground">
                什么时候用 / 简介 <span className="text-destructive">*</span>
              </label>
              <Input
                id="skill-desc"
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
                placeholder="例如：拆解爆款短视频结构，改写为繁体口播、合成配音并剪辑烧录字幕出片。"
                maxLength={240}
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="skill-body" className="text-xs font-medium text-foreground">
                执行步骤正文（Markdown） <span className="text-destructive">*</span>
              </label>
              <textarea
                id="skill-body"
                value={formBody}
                onChange={(e) => setFormBody(e.target.value)}
                rows={10}
                placeholder={
                  "# 流程目标\n\n## 执行步骤\n1. 先抽帧分析原视频节奏...\n2. 识别原片语音并改写口播...\n3. 合成配音并用流水线一次混音加字幕出片..."
                }
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-xs leading-relaxed text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20"
              />
              <p className="text-[11px] text-muted-foreground">
                正文上限 20KB，不要包含开头 <code className="font-mono">---</code>{" "}
                配置头，也不要写入密钥或账号密码。
              </p>
            </div>
          </div>

          <DialogFooter className="flex-wrap items-center justify-between gap-2">
            {!editingSlug && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="mr-auto text-xs text-muted-foreground"
                onClick={() => {
                  setEditorOpen(false);
                  onUsePrompt("帮我创建一个新技能：");
                }}
              >
                <Sparkles className="size-3.5" />
                改在对话里让 Lumi 帮我写
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => setEditorOpen(false)}>
              取消
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {editingSlug ? "保存修改" : "保存技能"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认弹窗（绝不用原生 confirm） */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>删除技能</DialogTitle>
            <DialogDescription>
              确定删除「{deleteTarget?.title}」吗？删除后下一回合起将不再可用。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? <Loader2 className="size-3.5 animate-spin" /> : null}
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
});
