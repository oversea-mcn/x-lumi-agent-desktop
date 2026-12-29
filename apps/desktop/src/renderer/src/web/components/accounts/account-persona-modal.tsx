import { FileText, Loader2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AccountAvatar } from "@/components/accounts/account-avatar";
import { PlatformIcon } from "@/components/platform-icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { type Caller, type KnowledgeDocItem, knowledgeApi, type SocialConnection } from "@/lib/api";

const ACCEPT_PERSONA_DOCS = ".pdf,.docx,.md,.markdown,.txt,.csv";
const MAX_PERSONA_FILE_BYTES = 20 * 1024 * 1024;
const DEFAULT_PERSONA_TEMPLATE = "账号昵称：\n发布语言：\n内容风格与语气：\n评论 / 私信互动口径：";

export function slugifyAccountPersonaFilename(conn: SocialConnection): string {
  const rawHandle = conn.username || conn.displayName || conn.alias || conn.platform;
  const base = `${conn.platform}-${rawHandle}`
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  const suffix = base || conn.connectionId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "persona";
  return `account-${suffix}.md`;
}

export function findAccountPersonaDoc(
  conn: SocialConnection,
  docs: KnowledgeDocItem[],
): KnowledgeDocItem | null {
  const expectedFilename = slugifyAccountPersonaFilename(conn).toLowerCase();
  const platform = conn.platform.toLowerCase();
  const cleanHandle = (conn.username || conn.displayName || "").replace(/^@/, "").toLowerCase();
  const accountDocs = docs.filter((d) => d.area === "account");
  return (
    accountDocs.find((d) => d.filename.toLowerCase() === expectedFilename) ??
    (cleanHandle
      ? accountDocs.find((d) => {
          if (d.scope.replace(/^@/, "").toLowerCase() !== cleanHandle) return false;
          const lowerFile = d.filename.toLowerCase();
          if (lowerFile.startsWith(`account-${platform}-`)) return true;
          const platInHeader = d.content.match(/^>\s*账号[：:].*?[（(]([^）)]+)[）)]/m)?.[1];
          return platInHeader ? platInHeader.trim().toLowerCase() === platform : false;
        })
      : undefined) ??
    null
  );
}

function parsePersonaMarkdown(doc: KnowledgeDocItem | null): { summary: string; body: string } {
  if (!doc) return { summary: "", body: DEFAULT_PERSONA_TEMPLATE };
  const summaryMatch = doc.content.match(/^>\s*摘要[：:]\s*(.+)$/m)?.[1]?.trim();
  const stripped = doc.content
    .replace(/^#\s+.+\n*/, "")
    .replace(/^(?:>\s*.+\n)+/, "")
    .trim();
  return {
    summary: summaryMatch || doc.summary || "",
    body: stripped || doc.content.trim(),
  };
}

export interface AccountPersonaModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  identity: Caller;
  workspaceId: string;
  connection: SocialConnection | null;
  existingDoc: KnowledgeDocItem | null;
  platformLabel: string;
  canWrite: boolean;
  onSaved: () => void;
  onToast: (msg: string) => void;
}

export function AccountPersonaModal({
  open,
  onOpenChange,
  identity,
  workspaceId,
  connection,
  existingDoc,
  platformLabel,
  canWrite,
  onSaved,
  onToast,
}: AccountPersonaModalProps) {
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const extractSeqRef = useRef(0);

  useEffect(() => {
    extractSeqRef.current += 1;
    if (!open || !connection || !workspaceId) {
      setExtracting(false);
      return;
    }
    const parsed = parsePersonaMarkdown(existingDoc);
    setSummary(parsed.summary);
    setBody(parsed.body);
    setUploadedFileName(null);
    setExtracting(false);
    return () => {
      extractSeqRef.current += 1;
    };
  }, [open, workspaceId, connection, existingDoc]);

  if (!connection) return null;

  const rawHandle = connection.username
    ? `@${connection.username.replace(/^@/, "")}`
    : connection.displayName || connection.connectionId;
  const displayName = connection.alias || rawHandle;
  const avatarLabel = rawHandle.replace(/^@/, "").slice(0, 2).toUpperCase() || "?";

  const handlePickFile = async (file: File | undefined | null) => {
    if (!file || extracting) return;
    if (file.size > MAX_PERSONA_FILE_BYTES) {
      onToast("单份文档不能超过 20MB");
      return;
    }
    const seq = ++extractSeqRef.current;
    setExtracting(true);
    try {
      const res = await knowledgeApi.extractFile(identity, workspaceId, file);
      if (seq !== extractSeqRef.current) return;
      if (res.status === "ok" && res.text.trim()) {
        setUploadedFileName(file.name);
        setBody(res.text.trim());
        const stem = file.name.replace(/\.[^.]+$/, "");
        setSummary((prev) => (prev.trim() ? prev : `来自「${stem}」`));
        onToast(`已读取「${file.name}」并填入下方人设内容`);
      } else {
        onToast(res.error || "未能从该文档提取出可读文字，请手动填写或换一份文档");
      }
    } catch (err) {
      if (seq !== extractSeqRef.current) return;
      onToast(err instanceof Error ? err.message : "读取文档失败");
    } finally {
      if (seq === extractSeqRef.current) {
        setExtracting(false);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || saving || extracting) return;
    const trimmedBody = body.trim();
    if (!trimmedBody) {
      onToast("请填写账号人设与发布偏好");
      return;
    }
    setSaving(true);
    try {
      const filename = existingDoc?.filename ?? slugifyAccountPersonaFilename(connection);
      const title = `${displayName} · 账号人设与发布偏好`;
      const trimmedSummary = summary.trim();
      const lines = [
        `# ${title}`,
        "",
        `> 账号：${rawHandle} (${platformLabel})`,
        ...(trimmedSummary ? [`> 摘要：${trimmedSummary}`] : []),
        ...(uploadedFileName ? [`> 来源：上传文档「${uploadedFileName}」`] : []),
        "",
        trimmedBody,
        "",
      ];
      await knowledgeApi.save(identity, workspaceId, filename, lines.join("\n"));
      onToast(`已保存 ${rawHandle} 的人设，并同步至「资产库 · 知识库」`);
      onOpenChange(false);
      onSaved();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "保存人设失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-[560px]">
        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col">
          <div className="flex items-center gap-3 border-b border-border/60 px-5 py-4 pr-12">
            <span className="relative inline-flex size-9 shrink-0 items-center justify-center">
              <AccountAvatar
                src={connection.avatarUrl}
                alt={displayName}
                fallbackText={avatarLabel}
                imgClassName="size-9 rounded-full border border-border object-cover"
                fallbackClassName="flex size-9 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground ring-1 ring-border"
              />
              <span className="absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full bg-card ring-2 ring-background">
                <PlatformIcon platform={connection.platform} className="size-3" />
              </span>
            </span>
            <div className="min-w-0">
              <DialogTitle className="truncate text-[15px] font-semibold">
                {displayName} · 账号人设与发布偏好
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-xs">
                {rawHandle} · {platformLabel}
              </DialogDescription>
            </div>
          </div>

          <div className="space-y-4 px-5 py-4">
            {canWrite && (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">
                  上传相关文档（选填）
                </span>
                <input
                  ref={fileRef}
                  type="file"
                  accept={ACCEPT_PERSONA_DOCS}
                  hidden
                  onChange={(e) => {
                    void handlePickFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                {uploadedFileName ? (
                  <div className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs">
                    <FileText className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {uploadedFileName}
                    </span>
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10.5px] text-muted-foreground">
                      已提取正文
                    </span>
                    <button
                      type="button"
                      aria-label="移除文件"
                      onClick={() => setUploadedFileName(null)}
                      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={extracting}
                    onClick={() => fileRef.current?.click()}
                    className="flex w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-3 text-center text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-muted/40 hover:text-foreground disabled:opacity-60"
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground/85">
                      {extracting ? (
                        <>
                          <Loader2 className="size-3.5 animate-spin" /> 正在提取文档内容…
                        </>
                      ) : (
                        <>
                          <Upload className="size-3.5" /> 上传相关文档，自动提取到下方人设
                        </>
                      )}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      支持账号介绍、品牌手册、过往脚本等（PDF / DOCX / Markdown / TXT）
                    </span>
                  </button>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="account-persona-summary"
                className="block text-xs font-medium text-muted-foreground"
              >
                人设一句话摘要（展示在账号列表）
              </label>
              <Input
                id="account-persona-summary"
                readOnly={!canWrite}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="例如：美国市场 · 英文 · 干货直给步骤"
                className="h-9 text-[13px]"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="account-persona-body"
                className="block text-xs font-medium text-muted-foreground"
              >
                详细人设与发布偏好（Lumi 写文案、回评论时自动参考）
              </label>
              <textarea
                id="account-persona-body"
                rows={7}
                readOnly={!canWrite}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="写清楚这个账号的语言、说话语气、标题偏好和评论区引流口径…"
                className="w-full rounded-xl border border-input bg-background p-3 text-[13px] leading-relaxed text-foreground outline-none focus-visible:border-ring"
              />
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-border/60 bg-muted/20 px-5 py-3">
            <span className="text-[11.5px] text-muted-foreground">
              保存后自动同步至「资产库 · 知识库」
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="rounded-full"
                onClick={() => onOpenChange(false)}
              >
                {canWrite ? "取消" : "关闭"}
              </Button>
              {canWrite && (
                <Button
                  type="submit"
                  size="sm"
                  className="rounded-full"
                  disabled={saving || extracting}
                >
                  {saving ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" /> 保存中…
                    </>
                  ) : (
                    "保存人设"
                  )}
                </Button>
              )}
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
