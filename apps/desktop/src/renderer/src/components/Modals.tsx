import type { ByokProviderId } from "@lumi-desktop/shared";
import { ChevronDown, ChevronRight, FolderOpen, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ProviderItem } from "../lib/daemon.ts";

interface NewWorkspaceModalProps {
  open: boolean;
  isWin: boolean;
  name: string;
  brand: string;
  dir: string;
  onChangeName: (v: string) => void;
  onChangeBrand: (v: string) => void;
  onChangeDir: (v: string) => void;
  onPickDir: () => void;
  onClose: () => void;
  onSubmit: () => void;
}

export function NewWorkspaceModal({
  open,
  isWin,
  name,
  brand,
  dir,
  onChangeName,
  onChangeBrand,
  onChangeDir,
  onPickDir,
  onClose,
  onSubmit,
}: NewWorkspaceModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-popover p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-ink">新建品牌工作区</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-ink-muted hover:bg-accent hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 text-xs">
          <div>
            <label className="mb-1.5 block font-medium text-ink-muted" htmlFor="ws-name">
              品牌或账号名称
            </label>
            <input
              id="ws-name"
              value={name}
              onChange={(e) => onChangeName(e.target.value)}
              placeholder="例如：北美 3C 测评主号"
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-[13px] text-ink outline-none focus:border-ring"
            />
          </div>
          <div>
            <label className="mb-1.5 block font-medium text-ink-muted" htmlFor="ws-tag">
              主打平台（可选）
            </label>
            <input
              id="ws-tag"
              value={brand}
              onChange={(e) => onChangeBrand(e.target.value)}
              placeholder="TikTok / YouTube / Instagram"
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-[13px] text-ink outline-none focus:border-ring"
            />
          </div>
          <div>
            <label className="mb-1.5 block font-medium text-ink-muted" htmlFor="ws-dir">
              本地素材文件夹
            </label>
            <div className="flex gap-2">
              <input
                id="ws-dir"
                value={dir}
                onChange={(e) => onChangeDir(e.target.value)}
                placeholder={isWin ? "C:\\Users\\you\\Videos\\BrandA" : "/Users/you/Movies/BrandA"}
                className="flex-1 rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-ink outline-none focus:border-ring"
              />
              {window.lumiDesktop && (
                <button
                  type="button"
                  onClick={onPickDir}
                  className="flex items-center gap-1.5 rounded-lg border border-border bg-secondary px-3 py-2 text-xs font-medium text-ink hover:bg-accent"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  浏览
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-3.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-accent hover:text-ink"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onSubmit}
            className="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
          >
            创建工作区
          </button>
        </div>
      </div>
    </div>
  );
}

interface SettingsModalProps {
  open: boolean;
  isWin?: boolean;
  wslAvailable?: boolean;
  wslDistros?: string[];
  executionTarget?: "local" | "wsl";
  wslDistro?: string | null;
  switchingHost?: boolean;
  onSelectExecutionTarget?: (target: "local" | "wsl", distro?: string | null) => void;
  providers: ProviderItem[];
  hasLumipathToken: boolean;
  selectedProvider: ByokProviderId;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  lumipathToken: string;
  onChangeProvider: (p: ByokProviderId) => void;
  onChangeApiKey: (v: string) => void;
  onChangeBaseUrl: (v: string) => void;
  onChangeDefaultModel: (v: string) => void;
  onChangeLumipathToken: (v: string) => void;
  onOpenOnboarding: () => void;
  onClose: () => void;
  onSave: () => void;
}

const PROVIDER_FRIENDLY_NAMES: Record<ByokProviderId, string> = {
  openrouter: "OpenRouter 聚合（推荐）",
  deepseek: "DeepSeek 官方",
  anthropic: "Claude (Anthropic)",
  openai: "ChatGPT (OpenAI)",
  google: "Google Gemini",
  ollama: "本机免费模型 (Ollama)",
  "openai-compatible": "其他兼容服务",
};

const QUICK_MODELS: Partial<Record<ByokProviderId, Array<{ id: string; label: string }>>> = {
  openrouter: [
    { id: "deepseek/deepseek-v4.1-flash-1214", label: "DeepSeek 4.1 Flash（推荐）" },
    { id: "deepseek/deepseek-v3.2", label: "DeepSeek V3.2" },
    { id: "qwen/qwen3-235b-a22b", label: "Qwen 3" },
  ],
  deepseek: [{ id: "deepseek-chat", label: "DeepSeek Chat" }],
  anthropic: [{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" }],
  openai: [{ id: "gpt-4.1", label: "GPT-4.1" }],
  google: [{ id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" }],
  ollama: [{ id: "qwen2.5:14b", label: "Qwen 2.5 (本机)" }],
};

export function SettingsModal({
  open,
  isWin = false,
  wslAvailable = false,
  wslDistros = [],
  executionTarget = "local",
  wslDistro = null,
  switchingHost = false,
  onSelectExecutionTarget,
  providers,
  hasLumipathToken,
  selectedProvider,
  apiKey,
  baseUrl,
  defaultModel,
  lumipathToken,
  onChangeProvider,
  onChangeApiKey,
  onChangeBaseUrl,
  onChangeDefaultModel,
  onChangeLumipathToken,
  onOpenOnboarding,
  onClose,
  onSave,
}: SettingsModalProps) {
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const currentInfo = providers.find((p) => p.provider === selectedProvider);
  const quickModels = QUICK_MODELS[selectedProvider] ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg space-y-4 rounded-2xl border border-border bg-popover p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-ink">高级设置</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-ink-muted hover:bg-accent hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 text-xs">
          {isWin && wslAvailable && onSelectExecutionTarget && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5">
              <div>
                <div className="font-medium text-ink">运行环境</div>
                <div className="text-[11px] text-ink-muted">
                  选择在本机 Windows 或 WSL 中运行工具与 CLI
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex items-center rounded-lg border border-border bg-muted/50 p-0.5 text-[11.5px]">
                  <button
                    type="button"
                    disabled={switchingHost}
                    onClick={() => onSelectExecutionTarget("local")}
                    className={`cursor-pointer rounded-md px-2.5 py-1 transition ${
                      executionTarget === "local"
                        ? "bg-card font-medium text-ink shadow-2xs"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    Windows 本机
                  </button>
                  <button
                    type="button"
                    disabled={switchingHost}
                    onClick={() => onSelectExecutionTarget("wsl", wslDistro ?? wslDistros[0])}
                    className={`cursor-pointer rounded-md px-2.5 py-1 transition ${
                      executionTarget === "wsl"
                        ? "bg-card font-medium text-ink shadow-2xs"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    WSL
                  </button>
                </div>
                {executionTarget === "wsl" && wslDistros.length > 1 && (
                  <select
                    value={wslDistro ?? wslDistros[0] ?? ""}
                    disabled={switchingHost}
                    onChange={(e) => onSelectExecutionTarget("wsl", e.target.value)}
                    className="h-7 rounded-md border border-input bg-background px-2 text-[11.5px] text-ink outline-none"
                  >
                    {wslDistros.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          )}

          {/* 可视化服务标签选择 */}
          <div className="flex flex-wrap gap-1.5">
            {providers.map((p) => {
              const active = p.provider === selectedProvider;
              return (
                <button
                  key={p.provider}
                  type="button"
                  onClick={() => onChangeProvider(p.provider)}
                  className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] transition ${
                    active
                      ? "border-harbor bg-surface-elevated font-medium text-ink"
                      : "border-border bg-card text-ink-muted hover:text-ink"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      p.hasApiKey || !p.requiresApiKey ? "bg-emerald-400" : "bg-ink-faint/40"
                    }`}
                  />
                  <span>{PROVIDER_FRIENDLY_NAMES[p.provider] ?? p.label}</span>
                </button>
              );
            })}
          </div>

          {currentInfo?.requiresApiKey ? (
            <div>
              <label className="mb-1.5 block font-medium text-ink-muted" htmlFor="prov-key">
                访问密钥（{currentInfo.hasApiKey ? "已配置，留空保持不变" : "粘贴一次即可"}）
              </label>
              <input
                id="prov-key"
                type="password"
                value={apiKey}
                onChange={(e) => onChangeApiKey(e.target.value)}
                placeholder={currentInfo.hasApiKey ? "••••••••（已安全保存）" : "粘贴你的访问密钥"}
                className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-ink outline-none focus:border-ring"
              />
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-card px-3 py-2 text-ink-muted">
              本机 Ollama 免费运行，无需填写密钥。
            </div>
          )}

          {quickModels.length > 0 && (
            <div>
              <span className="mb-1.5 block font-medium text-ink-muted">常用模型</span>
              <div className="flex flex-wrap gap-1.5">
                {quickModels.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onChangeDefaultModel(m.id)}
                    className={`rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                      defaultModel === m.id
                        ? "border-tide bg-tide/12 font-medium text-tide"
                        : "border-border bg-card text-ink-muted hover:text-ink"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 折叠高级选项（把 Base URL / 自定义模型 ID 藏起来，不吓普通用户） */}
          <div className="rounded-lg border border-border bg-card/60">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center gap-1.5 px-3 py-2 text-[11.5px] text-ink-muted hover:text-ink"
            >
              {showAdvanced ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              <span>高级选项（自定义模型名与服务地址）</span>
            </button>
            {showAdvanced && (
              <div className="grid grid-cols-2 gap-2.5 border-t border-border p-3">
                <div>
                  <label className="mb-1 block text-ink-muted" htmlFor="prov-model">
                    模型名称
                  </label>
                  <input
                    id="prov-model"
                    value={defaultModel}
                    onChange={(e) => onChangeDefaultModel(e.target.value)}
                    className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none focus:border-ring"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-ink-muted" htmlFor="prov-url">
                    服务地址
                  </label>
                  <input
                    id="prov-url"
                    value={baseUrl}
                    onChange={(e) => onChangeBaseUrl(e.target.value)}
                    className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none focus:border-ring"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-border pt-3.5">
            <label className="mb-1.5 block font-medium text-ink-muted" htmlFor="lp-token">
              LumiPath 社媒发布连接凭证（可选 · {hasLumipathToken ? "已连接" : "未连接"}）
            </label>
            <input
              id="lp-token"
              type="password"
              value={lumipathToken}
              onChange={(e) => onChangeLumipathToken(e.target.value)}
              placeholder="连接后，签核卡片点确认即可直接发布到各社媒账号"
              className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-ink outline-none focus:border-ring"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenOnboarding();
            }}
            className="text-xs text-ink-muted underline-offset-2 hover:text-ink hover:underline"
          >
            重新打开新手引导
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-border px-3.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-accent hover:text-ink"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={onSave}
              className="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
            >
              保存设置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
