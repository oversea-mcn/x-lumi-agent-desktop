import { type ToolCallMessagePartComponent, useScrollLock } from "@assistant-ui/react";
import { AlertCircle, Check, ChevronDown, Loader2 } from "lucide-react";
import { Collapsible } from "radix-ui";
import { useCallback, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const ANIMATION_DURATION = 200;

function cleanShort(raw: unknown, max = 36): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function basenameOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return null;
  const seg = trimmed.split(/[\\/]/).pop() ?? "";
  return cleanShort(seg, 36);
}

/**
 * 把各运行时的工具名（MCP / Claude SDK / Codex / Antigravity ACP / Pi）
 * 映射为干净的产品动作文案，不暴露底层路径、命令碎片或 SDK 内部名。
 */
export function friendlyStepName(toolName: string): string {
  const raw = toolName.trim();
  const lower = raw.toLowerCase();

  if (lower.startsWith("mcp__meta_ads__")) return "查询或操作 Meta 广告";
  if (lower.startsWith("mcp__tiktok_ads__")) return "查询或操作 TikTok 广告";

  // ACP / Antigravity 常见标题格式：File xxx / MCP Tool xxx / find ... / ls ... / mkdir ...
  if (/^file\s+/i.test(raw)) return "查看本地文件";
  if (/^mcp\s+tool\s+/i.test(raw)) {
    const inner = raw.replace(/^mcp\s+tool\s+/i, "").trim();
    return friendlyStepName(inner);
  }
  if (/^(find|ls|dir|tree)\b/i.test(raw)) return "浏览工作区文件";
  if (/^(mkdir|cp|mv|rm|touch)\b/i.test(raw)) return "整理工作区文件";
  if (/^(ffprobe|ffmpeg)\b/i.test(raw)) return "处理本地音视频";
  if (/^(cat|head|tail|sed|awk|rg|grep)\b/i.test(raw)) return "读取文件内容";
  if (/^(python|node|bash|sh|zsh|powershell)\b/i.test(raw)) return "执行处理脚本";

  const short = raw.split("__").pop() ?? raw;
  const map: Record<string, string> = {
    probe_media: "分析音视频信息",
    analyze_media: "查看图片或视频内容",
    extract_frames: "提取视频关键帧",
    transcode_video: "转码本地视频",
    clip_video: "剪辑本地视频",
    extract_audio: "提取视频音轨",
    list_media: "查看本地素材",
    scan_media: "扫描本地素材目录",
    generate_image: "生成图片",
    save_image: "保存图片到资产库",
    save_video: "保存视频到资产库",
    share_file: "生成可下载文件",
    preview_media: "生成草稿预览",
    generate_video: "提交 AI 视频生成",
    generate_speech: "合成语音配音",
    transcribe_audio: "识别语音并生成字幕",
    search_knowledge: "检索品牌知识库",
    save_knowledge: "保存品牌知识",
    list_skills: "查看技能列表",
    save_skill: "保存自定义技能",
    list_accounts: "查看绑定账号",
    list_connections: "查看绑定账号",
    list_comments: "获取社媒评论",
    propose_publish: "生成发布签核卡",
    propose_comment_reply: "生成评论回复签核卡",
    web_search: "检索外部资料",
    fetch_url: "读取网页内容",
    WebSearch: "检索外部资料",
    WebFetch: "读取网页内容",
    Read: "读取工作区文件",
    Write: "写入工作区文件",
    Edit: "编辑工作区文件",
    Glob: "查找工作区文件",
    Grep: "检索工作区内容",
    Bash: "执行工作区命令",
    read: "读取工作区文件",
    write: "写入工作区文件",
    edit: "编辑工作区文件",
    bash: "执行工作区命令",
  };
  return map[short] ?? map[raw] ?? "执行处理步骤";
}

/**
 * 提取安全短副标题（仅文件名/搜索词/域名，屏蔽内部系统路径与冗长 shell 参数）。
 */
export function friendlyStepSubtitle(toolName: string, args: unknown): string | null {
  const raw = toolName.trim();

  // `File ../../../.../ep15.jpg` -> `ep15.jpg`（屏蔽隐藏目录/系统路径）
  if (/^file\s+/i.test(raw)) {
    const rest = raw.replace(/^file\s+/i, "").trim();
    if (rest.includes(".gemini") || rest.includes(".orca") || rest.includes("antigravity")) {
      return null;
    }
    return basenameOf(rest);
  }

  if (!args || typeof args !== "object") return null;
  const a = args as Record<string, unknown>;
  const short = raw.split("__").pop() ?? raw;

  if (short === "Read" || short === "Write" || short === "Edit" || short === "read") {
    return basenameOf(a.file_path ?? a.path);
  }
  if (short === "Glob" || short === "Grep") {
    return cleanShort(a.pattern, 32);
  }
  if (short === "web_search" || short === "WebSearch" || short === "search_knowledge") {
    return cleanShort(a.query, 36);
  }
  if (short === "fetch_url" || short === "WebFetch") {
    const rawUrl = typeof a.url === "string" ? a.url.trim() : "";
    if (!rawUrl) return null;
    try {
      return cleanShort(new URL(rawUrl).hostname, 36);
    } catch {
      return null;
    }
  }
  if (short === "probe_media" || short === "analyze_media" || short === "clip_video") {
    return basenameOf(a.path ?? a.filePath ?? a.inputPath);
  }
  if (short === "Bash" || short === "bash") {
    return cleanShort(a.description, 36);
  }
  return null;
}

function previewText(v: unknown, max = 2000): string {
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2);
  return s.length > max ? `${s.slice(0, max)}\n…（已省略 ${s.length - max} 字）` : s;
}

/** 单个执行步骤条目：默认收起，位于 ChainOfThought 折叠块内，点击可展开查看摘要。 */
export const ToolStepFallback: ToolCallMessagePartComponent = ({
  toolName,
  args,
  result,
  isError,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const lockScroll = useScrollLock(rootRef, ANIMATION_DURATION);

  const isRunning = result === undefined;
  const title = friendlyStepName(toolName);
  const subtitle = friendlyStepSubtitle(toolName, args);
  const statusText = isRunning ? "处理中" : isError ? "未完成" : "已完成";

  const hasDetail =
    (typeof result === "string" && result.trim().length > 0 && result !== "ok") ||
    (result !== undefined && typeof result !== "string");

  const handleOpenChange = useCallback(
    (next: boolean) => {
      lockScroll();
      setOpen(next);
    },
    [lockScroll],
  );

  if (!hasDetail) {
    return (
      <div className="flex w-fit max-w-full items-center gap-1.5 py-0.5 text-xs text-muted-foreground">
        {isRunning ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-tide" />
        ) : isError ? (
          <AlertCircle className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <Check className="size-3.5 shrink-0 text-tide" />
        )}
        <span className={cn("truncate font-medium text-foreground/85", isRunning && "aui-shimmer")}>
          {title}
        </span>
        {subtitle && (
          <span className="max-w-[200px] truncate text-[11px] text-muted-foreground">
            · {subtitle}
          </span>
        )}
        <span className="shrink-0 text-[11px] text-muted-foreground/80">· {statusText}</span>
      </div>
    );
  }

  return (
    <Collapsible.Root
      ref={rootRef}
      open={open}
      onOpenChange={handleOpenChange}
      className="w-full text-xs"
    >
      <Collapsible.Trigger
        type="button"
        className="group/step flex w-fit max-w-full cursor-pointer items-center gap-1.5 py-0.5 text-muted-foreground transition-colors hover:text-foreground"
      >
        {isRunning ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-tide" />
        ) : isError ? (
          <AlertCircle className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <Check className="size-3.5 shrink-0 text-tide" />
        )}
        <span className={cn("truncate font-medium text-foreground/85", isRunning && "aui-shimmer")}>
          {title}
        </span>
        {subtitle && (
          <span className="max-w-[200px] truncate text-[11px] text-muted-foreground">
            · {subtitle}
          </span>
        )}
        <span className="shrink-0 text-[11px] text-muted-foreground/80">· {statusText}</span>
        <ChevronDown className="size-3 shrink-0 -rotate-90 transition-transform duration-200 group-data-open/step:rotate-0" />
      </Collapsible.Trigger>

      <Collapsible.Content className="overflow-hidden data-closed:animate-[collapsible-up_200ms_ease-out] data-open:animate-[collapsible-down_200ms_ease-out]">
        <div className="my-1 rounded-xl border border-border/70 bg-muted/35 p-2.5 text-muted-foreground">
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px]">
            {previewText(result)}
          </pre>
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
};
