import { CheckCircle2, Loader2, Pencil, Plug, Plus, Trash2, XCircle, Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ManualOAuthGuide, type ManualOAuthSession } from "@/components/mcp/manual-oauth-guide";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
  type CustomMcpTestResult,
  mcpServersApi,
  type WorkspaceMcpServerInfo,
} from "@/lib/api";

interface HeaderDraft {
  id: string;
  key: string;
  value: string;
}

let headerDraftSeq = 0;
function makeHeaderDraft(key = "", value = ""): HeaderDraft {
  headerDraftSeq += 1;
  return { id: `hd_${headerDraftSeq}`, key, value };
}

export function WorkspaceMcpServersCard({
  identity,
  canWrite,
}: {
  identity: Caller;
  canWrite: boolean;
}) {
  const [items, setItems] = useState<WorkspaceMcpServerInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const popupTimerRef = useRef<number | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<WorkspaceMcpServerInfo | null>(null);
  const [formSlug, setFormSlug] = useState("");
  const [formName, setFormName] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [formTransport, setFormTransport] = useState<"http" | "sse">("http");
  const [formAuthType, setFormAuthType] = useState<"none" | "headers" | "oauth">("headers");
  const [formOAuthClientId, setFormOAuthClientId] = useState("");
  const [formOAuthClientSecret, setFormOAuthClientSecret] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formHeaders, setFormHeaders] = useState<HeaderDraft[]>(() => [
    makeHeaderDraft("Authorization", ""),
  ]);
  const [replaceHeaders, setReplaceHeaders] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [authorizingId, setAuthorizingId] = useState<string | null>(null);
  const [manualOAuth, setManualOAuth] = useState<Record<string, ManualOAuthSession>>({});

  const [deleteTarget, setDeleteTarget] = useState<WorkspaceMcpServerInfo | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, CustomMcpTestResult>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await mcpServersApi.list(identity);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载外部工具连接失败");
    } finally {
      setLoading(false);
    }
  }, [identity]);

  useEffect(() => {
    void load();
  }, [load]);

  const clearPopupTimer = useCallback(() => {
    if (popupTimerRef.current !== null) {
      window.clearInterval(popupTimerRef.current);
      popupTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data as { type?: unknown; ok?: unknown; error?: unknown } | null;
      if (data?.type !== "lumi_mcp_oauth_done") return;
      clearPopupTimer();
      setAuthorizingId(null);
      if (data.ok) {
        setActionError(null);
        void load();
      } else if (typeof data.error === "string") {
        setActionError(`OAuth 授权未完成：${data.error}`);
      }
    };
    window.addEventListener("message", onMsg);
    return () => {
      window.removeEventListener("message", onMsg);
      clearPopupTimer();
    };
  }, [load, clearPopupTimer]);

  const openCreate = () => {
    setEditing(null);
    setFormSlug("");
    setFormName("");
    setFormUrl("");
    setFormTransport("http");
    setFormAuthType("headers");
    setFormOAuthClientId("");
    setFormOAuthClientSecret("");
    setFormDesc("");
    setFormHeaders([makeHeaderDraft("Authorization", "")]);
    setReplaceHeaders(true);
    setFormError(null);
    setEditOpen(true);
  };

  const openEdit = (item: WorkspaceMcpServerInfo) => {
    setEditing(item);
    setFormSlug(item.slug);
    setFormName(item.name);
    setFormUrl(item.url);
    setFormTransport(item.transport);
    setFormAuthType(item.authType);
    setFormOAuthClientId("");
    setFormOAuthClientSecret("");
    setFormDesc(item.description ?? "");
    setFormHeaders(
      item.headerNames.length > 0
        ? item.headerNames.map((k) => makeHeaderDraft(k, ""))
        : [makeHeaderDraft("Authorization", "")],
    );
    setReplaceHeaders(false);
    setFormError(null);
    setEditOpen(true);
  };

  const collectHeaders = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const row of formHeaders) {
      const k = row.key.trim();
      if (!k || !row.value) continue;
      out[k] = row.value;
    }
    return out;
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        await mcpServersApi.update(identity, editing.id, {
          name: formName.trim(),
          url: formUrl.trim(),
          transport: formTransport,
          authType: formAuthType,
          description: formDesc.trim() || null,
          ...(formAuthType === "headers" && replaceHeaders ? { headers: collectHeaders() } : {}),
          ...(formAuthType === "oauth" && formOAuthClientId.trim()
            ? { oauthClientId: formOAuthClientId.trim() }
            : {}),
          ...(formAuthType === "oauth" && formOAuthClientSecret.trim()
            ? { oauthClientSecret: formOAuthClientSecret.trim() }
            : {}),
        });
      } else {
        await mcpServersApi.create(identity, {
          slug: formSlug.trim().toLowerCase(),
          name: formName.trim(),
          url: formUrl.trim(),
          transport: formTransport,
          authType: formAuthType,
          description: formDesc.trim() || null,
          headers: formAuthType === "headers" ? collectHeaders() : undefined,
          oauthClientId:
            formAuthType === "oauth" && formOAuthClientId.trim()
              ? formOAuthClientId.trim()
              : undefined,
          oauthClientSecret:
            formAuthType === "oauth" && formOAuthClientSecret.trim()
              ? formOAuthClientSecret.trim()
              : undefined,
        });
      }
      if (editing) {
        setManualOAuth((prev) => {
          if (!prev[editing.id]) return prev;
          const next = { ...prev };
          delete next[editing.id];
          return next;
        });
      }
      setEditOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (item: WorkspaceMcpServerInfo) => {
    setActionError(null);
    try {
      await mcpServersApi.update(identity, item.id, { enabled: !item.enabled });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "切换状态失败");
    }
  };

  const handleStartOAuth = async (item: WorkspaceMcpServerInfo) => {
    if (authorizingId) return;
    setAuthorizingId(item.id);
    setActionError(null);
    clearPopupTimer();
    try {
      const { authorizeUrl, callbackMode } = await mcpServersApi.startOAuth(identity, item.id);
      let parsedAuth: URL;
      try {
        parsedAuth = new URL(authorizeUrl);
      } catch {
        throw new Error("返回的授权地址格式无效");
      }
      if (parsedAuth.protocol !== "https:") {
        throw new Error("授权地址必须使用 HTTPS");
      }
      if (callbackMode === "manual") {
        if (window.lumiDesktop) {
          void window.lumiDesktop.openExternal(authorizeUrl);
        } else {
          window.open(authorizeUrl, "_blank", "popup=yes,width=620,height=720,noopener,noreferrer");
        }
        setManualOAuth((prev) => ({
          ...prev,
          [item.id]: {
            serverId: item.id,
            serverName: item.name,
            authorizeUrl,
          },
        }));
        setAuthorizingId(null);
        return;
      }
      if (window.lumiDesktop) {
        await window.lumiDesktop.openExternal(authorizeUrl);
        let ticks = 0;
        popupTimerRef.current = window.setInterval(() => {
          ticks += 1;
          void load();
          if (ticks >= 20) {
            clearPopupTimer();
            setAuthorizingId(null);
          }
        }, 3000);
        return;
      }
      const popup = window.open(authorizeUrl, "lumi_mcp_oauth", "width=620,height=720");
      if (!popup) {
        setActionError("浏览器拦截了授权弹窗，请允许弹出窗口后重试");
        setAuthorizingId(null);
        return;
      }
      popupTimerRef.current = window.setInterval(() => {
        if (popup.closed) {
          clearPopupTimer();
          setAuthorizingId(null);
        }
      }, 500);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "发起 OAuth 授权失败");
      setAuthorizingId(null);
    }
  };

  const handleTest = async (item: WorkspaceMcpServerInfo) => {
    if (testingId) return;
    setTestingId(item.id);
    try {
      const res = await mcpServersApi.test(identity, item.id);
      setTestResults((prev) => ({ ...prev, [item.id]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [item.id]: {
          ok: false,
          latencyMs: 0,
          error: err instanceof Error ? err.message : "测试连接失败",
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await mcpServersApi.remove(identity, deleteTarget.id);
      const deletedId = deleteTarget.id;
      setManualOAuth((prev) => {
        if (!prev[deletedId]) return prev;
        const next = { ...prev };
        delete next[deletedId];
        return next;
      });
      setDeleteTarget(null);
      await load();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Card className="rounded-xl border-border/80 shadow-sm">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Plug className="size-4 text-primary" />
                <CardTitle>自定义远程 MCP</CardTitle>
                <Badge variant="secondary" className="font-mono text-[11px]">
                  {items.length}/10
                </Badge>
              </div>
              <CardDescription className="mt-1">
                对当前账号下所有品牌空间共享生效；鉴权请求头加密托管，对话自动可用
              </CardDescription>
            </div>
            {canWrite && (
              <Button size="sm" onClick={openCreate}>
                <Plus className="size-3.5" />
                添加 MCP
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {actionError ? (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-fg)]">
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="shrink-0 underline hover:opacity-80"
              >
                关闭
              </button>
            </div>
          ) : null}
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>加载中…</span>
            </div>
          ) : error ? (
            <p className="py-2 text-sm text-[var(--status-err-fg)]">{error}</p>
          ) : items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
              暂未接入自定义远程 MCP。你可以添加第三方服务地址与 API 密钥，下一轮对话中会自动挂载。
            </p>
          ) : (
            <div className="divide-y divide-border/60">
              {items.map((item) => {
                const tr = testResults[item.id];
                const manualSession = manualOAuth[item.id];
                return (
                  <div key={item.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-foreground">{item.name}</span>
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {item.slug}
                          </Badge>
                          <Badge variant="secondary" className="font-mono text-[10px] uppercase">
                            {item.transport}
                          </Badge>
                          <Badge variant={item.enabled ? "ok" : "muted"} className="text-[10px]">
                            {item.enabled ? "已启用" : "已停用"}
                          </Badge>
                          {item.authType === "oauth" ? (
                            <Badge
                              variant={
                                item.oauthStatus === "connected"
                                  ? "ok"
                                  : item.oauthStatus === "expired"
                                    ? "err"
                                    : "warn"
                              }
                              className="text-[10px]"
                            >
                              {item.oauthStatus === "connected"
                                ? "OAuth 已授权"
                                : item.oauthStatus === "expired"
                                  ? "授权已过期"
                                  : "未授权"}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                          {item.url}
                        </p>
                        {item.headerNames.length > 0 ? (
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            <span className="text-[11px] text-muted-foreground">
                              已加密请求头：
                            </span>
                            {item.headerNames.map((h) => (
                              <Badge key={h} variant="muted" className="font-mono text-[10px]">
                                {h}
                              </Badge>
                            ))}
                          </div>
                        ) : null}
                        {item.description ? (
                          <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>
                        ) : null}
                      </div>
                      {canWrite && (
                        <div className="flex shrink-0 items-center gap-1">
                          {item.authType === "oauth" ? (
                            <Button
                              size="sm"
                              variant={item.oauthStatus === "connected" ? "outline" : "default"}
                              disabled={authorizingId === item.id}
                              onClick={() => void handleStartOAuth(item)}
                            >
                              {authorizingId === item.id ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : null}
                              {item.oauthStatus === "connected" ? "重新授权" : "去授权"}
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={testingId === item.id}
                            onClick={() => void handleTest(item)}
                          >
                            {testingId === item.id ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Zap className="size-3.5" />
                            )}
                            测试
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void handleToggleEnabled(item)}
                          >
                            {item.enabled ? "停用" : "启用"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`编辑 ${item.name}`}
                            onClick={() => openEdit(item)}
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`删除 ${item.name}`}
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget(item);
                            }}
                          >
                            <Trash2 className="size-3.5 text-[var(--status-err-fg)]" />
                          </Button>
                        </div>
                      )}
                    </div>
                    {item.authType === "oauth" && manualSession ? (
                      <ManualOAuthGuide
                        key={manualSession.authorizeUrl}
                        session={manualSession}
                        onSubmit={async (callbackUrl) => {
                          await mcpServersApi.completeOAuth(identity, item.id, callbackUrl);
                          setManualOAuth((prev) => {
                            if (prev[item.id]?.authorizeUrl !== manualSession.authorizeUrl) {
                              return prev;
                            }
                            const next = { ...prev };
                            delete next[item.id];
                            return next;
                          });
                          setActionError(null);
                          await load();
                        }}
                        onCancel={() =>
                          setManualOAuth((prev) => {
                            const next = { ...prev };
                            delete next[item.id];
                            return next;
                          })
                        }
                      />
                    ) : null}
                    {tr ? (
                      <div
                        className={`flex items-start gap-1.5 rounded-md px-2.5 py-1.5 text-xs ${
                          tr.ok
                            ? "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]"
                            : "bg-[var(--status-err-bg)] text-[var(--status-err-fg)]"
                        }`}
                      >
                        {tr.ok ? (
                          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
                        ) : (
                          <XCircle className="mt-0.5 size-3.5 shrink-0" />
                        )}
                        <div className="min-w-0">
                          {tr.ok ? (
                            <span>
                              连接正常（{tr.latencyMs}ms）
                              {typeof tr.toolCount === "number"
                                ? `，发现 ${tr.toolCount} 个工具`
                                : ""}
                              {tr.sampleTools && tr.sampleTools.length > 0
                                ? `：${tr.sampleTools.slice(0, 6).join("、")}`
                                : ""}
                            </span>
                          ) : (
                            <span>{tr.error || "连接失败"}</span>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? `编辑 ${editing.name}` : "添加自定义远程 MCP"}</DialogTitle>
            <DialogDescription>
              支持公开 HTTPS 远程地址；鉴权请求头会在服务端加密存储，不向对话沙箱暴露明文。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground" htmlFor="mcp-slug-input">
                  标识名（Slug）
                </label>
                <Input
                  id="mcp-slug-input"
                  value={formSlug}
                  disabled={Boolean(editing)}
                  onChange={(e) => setFormSlug(e.target.value.toLowerCase())}
                  placeholder="例如 libtv"
                  className="font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground" htmlFor="mcp-name-input">
                  显示名称
                </label>
                <Input
                  id="mcp-name-input"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如 LibTV 素材服务"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground" htmlFor="mcp-url-input">
                远程地址（HTTPS）
              </label>
              <Input
                id="mcp-url-input"
                value={formUrl}
                onChange={(e) => setFormUrl(e.target.value)}
                placeholder="https://example.com/mcp"
                className="font-mono text-sm"
              />
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-foreground">传输协议</span>
                <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
                  {(["http", "sse"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setFormTransport(t)}
                      className={`cursor-pointer rounded-md px-3 py-1 font-mono uppercase transition-colors ${
                        formTransport === t
                          ? "bg-card text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-foreground">认证方式</span>
                <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
                  {(
                    [
                      ["none", "无需认证"],
                      ["headers", "静态请求头"],
                      ["oauth", "OAuth 2.1"],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setFormAuthType(k)}
                      className={`cursor-pointer rounded-md px-2.5 py-1 transition-colors ${
                        formAuthType === k
                          ? "bg-card text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground" htmlFor="mcp-desc-input">
                备注（可选）
              </label>
              <Input
                id="mcp-desc-input"
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
                placeholder="说明该工具用途"
              />
            </div>

            {formAuthType === "oauth" ? (
              <div className="space-y-2 rounded-lg border border-border/70 p-3">
                <p className="text-xs text-muted-foreground">
                  保存后在列表点击「去授权」，系统将自动发现该 MCP 的 OAuth
                  授权地址并弹出登录窗，令牌加密托管并自动续期。
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    value={formOAuthClientId}
                    onChange={(e) => setFormOAuthClientId(e.target.value)}
                    placeholder={
                      editing
                        ? "重新填写 Client ID（留空保持原配置）"
                        : "Client ID（支持动态注册时可留空）"
                    }
                    className="font-mono text-xs"
                  />
                  <Input
                    type="password"
                    value={formOAuthClientSecret}
                    onChange={(e) => setFormOAuthClientSecret(e.target.value)}
                    placeholder={
                      editing ? "重新填写 Client Secret（留空保持原配置）" : "Client Secret（可选）"
                    }
                    className="font-mono text-xs"
                  />
                </div>
              </div>
            ) : formAuthType === "headers" ? (
              <div className="space-y-2 rounded-lg border border-border/70 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-foreground">
                    鉴权请求头（可选，加密存储）
                  </span>
                  {editing ? (
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={replaceHeaders}
                        onChange={(e) => setReplaceHeaders(e.target.checked)}
                      />
                      <span>重新设置请求头</span>
                    </label>
                  ) : null}
                </div>
                {replaceHeaders ? (
                  <div className="space-y-2">
                    {formHeaders.map((row) => (
                      <div key={row.id} className="flex items-center gap-2">
                        <Input
                          value={row.key}
                          onChange={(e) =>
                            setFormHeaders((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, key: e.target.value } : r,
                              ),
                            )
                          }
                          placeholder="Header 名称，如 Authorization"
                          className="w-44 font-mono text-xs"
                        />
                        <Input
                          type="password"
                          value={row.value}
                          onChange={(e) =>
                            setFormHeaders((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, value: e.target.value } : r,
                              ),
                            )
                          }
                          placeholder="Bearer xxx"
                          className="flex-1 font-mono text-xs"
                        />
                      </div>
                    ))}
                    {formHeaders.length < 10 ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        type="button"
                        onClick={() => setFormHeaders((prev) => [...prev, makeHeaderDraft()])}
                      >
                        <Plus className="size-3.5" />
                        添加请求头
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {editing?.hasHeaders
                      ? `当前已保存请求头：${editing.headerNames.join("、")}。勾选上方「重新设置请求头」可覆盖。`
                      : "当前未配置请求头。勾选上方「重新设置请求头」可添加。"}
                  </p>
                )}
              </div>
            ) : null}
            {formError ? <p className="text-xs text-[var(--status-err-fg)]">{formError}</p> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setEditOpen(false)}>
              取消
            </Button>
            <Button
              disabled={saving || !formSlug.trim() || !formName.trim() || !formUrl.trim()}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除自定义 MCP</DialogTitle>
            <DialogDescription>
              确定删除 <span className="font-medium">{deleteTarget?.name}</span>（
              <span className="font-mono">{deleteTarget?.slug}</span>
              ）吗？删除后下一轮对话将不再挂载该工具。
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p className="text-xs text-[var(--status-err-fg)]">{deleteError}</p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => {
                setDeleteTarget(null);
                setDeleteError(null);
              }}
            >
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void handleDelete()}>
              {deleting ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
