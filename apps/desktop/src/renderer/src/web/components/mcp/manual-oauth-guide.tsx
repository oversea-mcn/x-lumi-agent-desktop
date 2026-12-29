import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface ManualOAuthSession {
  serverId: string;
  serverName: string;
  authorizeUrl: string;
}

/**
 * 仅允许本地回调的第三方服务（如 LibTV）的两步式授权引导：
 * 第 1 步在授权小窗登录同意；第 2 步复制跳转后空白页的地址栏粘贴回来即可完成换票。
 */
export function ManualOAuthGuide({
  session,
  onSubmit,
  onCancel,
}: {
  session: ManualOAuthSession;
  onSubmit: (callbackUrl: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [pastedUrl, setPastedUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const openAuthPage = () => {
    try {
      const parsed = new URL(session.authorizeUrl);
      if (parsed.protocol !== "https:") return;
      if (window.lumiDesktop) {
        void window.lumiDesktop.openExternal(session.authorizeUrl);
      } else {
        window.open(
          session.authorizeUrl,
          "_blank",
          "popup=yes,width=620,height=720,noopener,noreferrer",
        );
      }
    } catch {
      setLocalError("授权地址格式无效，请取消后重试");
    }
  };

  const handleSubmit = async () => {
    const trimmed = pastedUrl.trim();
    if (!trimmed || submitting) return;
    setLocalError(null);
    setSubmitting(true);
    try {
      await onSubmit(trimmed);
      setPastedUrl("");
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "授权完成失败，请核对粘贴的网址");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mt-2.5 rounded-lg border border-[var(--status-warn-fg)]/30 bg-card p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">完成 2 步授权 · {session.serverName}</span>
        <button
          type="button"
          onClick={onCancel}
          className="text-[11px] text-muted-foreground underline hover:text-foreground"
        >
          取消
        </button>
      </div>

      <ol className="mt-2 space-y-1.5 leading-relaxed text-muted-foreground">
        <li className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-foreground">
            1
          </span>
          <span>
            已尝试弹出 {session.serverName} 授权小窗，登录后点「同意授权」；若未弹出可点右侧打开。
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 px-2 text-[11px]"
            onClick={openAuthPage}
          >
            <ExternalLink className="size-3" />
            打开授权页
          </Button>
        </li>
        <li className="flex items-start gap-1.5">
          <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-foreground">
            2
          </span>
          <span>
            同意后浏览器会跳到一个
            <strong className="font-medium text-foreground">打不开的空白页</strong>
            （正常现象），直接
            <strong className="font-medium text-foreground">复制该页面的浏览器地址栏</strong>
            粘贴到下面：
          </span>
        </li>
      </ol>

      <div className="mt-2.5 flex items-center gap-2">
        <Input
          value={pastedUrl}
          onChange={(e) => {
            setPastedUrl(e.target.value);
            if (localError) setLocalError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder="粘贴跳转后的完整浏览器地址栏网址"
          className="h-8 font-mono text-xs"
          autoComplete="off"
        />
        <Button
          type="button"
          size="sm"
          className="h-8 shrink-0"
          disabled={submitting || !pastedUrl.trim()}
          onClick={() => void handleSubmit()}
        >
          {submitting ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="size-3.5" />
          )}
          完成授权
        </Button>
      </div>

      {localError ? (
        <p className="mt-1.5 text-[11px] text-[var(--status-err-fg)]">{localError}</p>
      ) : null}
    </div>
  );
}
