import { KeyRound, Loader2, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
import { type Caller, envVarsApi, type WorkspaceEnvVarInfo } from "@/lib/api";

export function WorkspaceEnvVarsCard({
  identity,
  canWrite,
}: {
  identity: Caller;
  canWrite: boolean;
}) {
  const [items, setItems] = useState<WorkspaceEnvVarInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [formKey, setFormKey] = useState("");
  const [formValue, setFormValue] = useState("");
  const [formSecret, setFormSecret] = useState(true);
  const [formDesc, setFormDesc] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importSecret, setImportSecret] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const [deleteKey, setDeleteKey] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await envVarsApi.list(identity);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载环境变量失败");
    } finally {
      setLoading(false);
    }
  }, [identity]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditingKey(null);
    setFormKey("");
    setFormValue("");
    setFormSecret(true);
    setFormDesc("");
    setFormError(null);
    setEditOpen(true);
  };

  const openEdit = (item: WorkspaceEnvVarInfo) => {
    setEditingKey(item.key);
    setFormKey(item.key);
    setFormValue("");
    setFormSecret(item.isSecret);
    setFormDesc(item.description ?? "");
    setFormError(null);
    setEditOpen(true);
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setFormError(null);
    try {
      await envVarsApi.upsert(identity, {
        key: formKey.trim().toUpperCase(),
        value: formValue,
        isSecret: formSecret,
        description: formDesc.trim() || null,
      });
      setEditOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async () => {
    if (importing) return;
    setImporting(true);
    setImportError(null);
    try {
      const res = await envVarsApi.importDotEnv(identity, {
        raw: importText,
        isSecret: importSecret,
      });
      setItems(res.items);
      setImportText("");
      setImportOpen(false);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "导入失败");
    } finally {
      setImporting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteKey || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await envVarsApi.remove(identity, deleteKey);
      setDeleteKey(null);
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
                <KeyRound className="size-4 text-primary" />
                <CardTitle>环境变量与密钥</CardTitle>
                <Badge variant="secondary" className="font-mono text-[11px]">
                  {items.length}/50
                </Badge>
              </div>
              <CardDescription className="mt-1">
                对当前账号下所有品牌空间共享生效，所有值加密存储并在运行环境自动注入
              </CardDescription>
            </div>
            {canWrite && (
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setImportError(null);
                    setImportOpen(true);
                  }}
                >
                  <Upload className="size-3.5" />
                  导入 .env
                </Button>
                <Button size="sm" onClick={openCreate}>
                  <Plus className="size-3.5" />
                  添加变量
                </Button>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>加载中…</span>
            </div>
          ) : error ? (
            <p className="py-2 text-sm text-[var(--status-err-fg)]">{error}</p>
          ) : items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
              暂未配置自定义环境变量。你可以添加第三方服务密钥或常用配置，供自定义技能脚本直接读取。
            </p>
          ) : (
            <div className="divide-y divide-border/60">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-foreground">
                        {item.key}
                      </span>
                      <Badge variant={item.isSecret ? "muted" : "outline"} className="text-[10px]">
                        {item.isSecret ? "密钥" : "配置"}
                      </Badge>
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {item.maskedPreview}
                      </span>
                    </div>
                    {item.description ? (
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {item.description}
                      </p>
                    ) : null}
                  </div>
                  {canWrite && (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`编辑 ${item.key}`}
                        onClick={() => openEdit(item)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`删除 ${item.key}`}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteKey(item.key);
                        }}
                      >
                        <Trash2 className="size-3.5 text-[var(--status-err-fg)]" />
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingKey ? `更新变量 ${editingKey}` : "添加环境变量"}</DialogTitle>
            <DialogDescription>
              变量名仅支持大写字母、数字和下划线；平台保留前缀（如 LUMI_）不可覆盖。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground" htmlFor="env-key-input">
                变量名
              </label>
              <Input
                id="env-key-input"
                value={formKey}
                disabled={Boolean(editingKey)}
                onChange={(e) => setFormKey(e.target.value.toUpperCase())}
                placeholder="例如 MY_API_KEY"
                className="font-mono text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground" htmlFor="env-val-input">
                {editingKey ? "新变量值（保存后覆盖旧值）" : "变量值"}
              </label>
              <Input
                id="env-val-input"
                type={formSecret ? "password" : "text"}
                value={formValue}
                onChange={(e) => setFormValue(e.target.value)}
                placeholder="输入变量值"
                className="font-mono text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground" htmlFor="env-desc-input">
                备注（可选）
              </label>
              <Input
                id="env-desc-input"
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
                placeholder="说明用途，方便团队识别"
              />
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={formSecret}
                onChange={(e) => setFormSecret(e.target.checked)}
              />
              <span>标记为密钥（列表仅展示掩码，不回显明文）</span>
            </label>
            {formError ? <p className="text-xs text-[var(--status-err-fg)]">{formError}</p> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setEditOpen(false)}>
              取消
            </Button>
            <Button
              disabled={saving || !formKey.trim() || !formValue}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>批量导入 .env</DialogTitle>
            <DialogDescription>
              每行一条 KEY=VALUE（自动忽略空行与 # 注释，同名变量会被覆盖）。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={7}
              placeholder={"MY_SERVICE_KEY=xxx\nDEFAULT_REGION=zh-TW"}
              className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={importSecret}
                onChange={(e) => setImportSecret(e.target.checked)}
              />
              <span>导入项默认标记为密钥（列表掩码展示）</span>
            </label>
            {importError ? (
              <p className="text-xs text-[var(--status-err-fg)]">{importError}</p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={importing} onClick={() => setImportOpen(false)}>
              取消
            </Button>
            <Button disabled={importing || !importText.trim()} onClick={() => void handleImport()}>
              {importing ? "导入中…" : "确认导入"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(deleteKey)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteKey(null);
            setDeleteError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除环境变量</DialogTitle>
            <DialogDescription>
              确定删除 <span className="font-mono font-medium">{deleteKey}</span>{" "}
              吗？删除后下一轮对话将不再注入该变量。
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
                setDeleteKey(null);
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
