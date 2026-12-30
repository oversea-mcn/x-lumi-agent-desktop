import type { LocalMediaItem } from "@lumi-desktop/shared";
import { FileText, FolderOpen, Image as ImageIcon, Loader2, Play, User, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PlatformIcon } from "@/components/platform-icon";
import {
  connectionsApi,
  type KnowledgeDocItem,
  knowledgeApi,
  type SocialConnection,
} from "@/lib/api";

export interface AtMentionMatch {
  start: number;
  end: number;
  query: string;
}

/**
 * 检测光标前是否处于 `@引用` 触发态（与 x-lumi-agent `detectAtMention` 1:1 对齐）：
 * 忽略邮箱中的 `@`（前面紧跟 ASCII 字母/数字/下划线/点时不触发）。
 */
export function detectAtMention(value: string, cursor: number): AtMentionMatch | null {
  if (cursor <= 0 || cursor > value.length) return null;
  const before = value.slice(0, cursor);
  const atIdx = before.lastIndexOf("@");
  if (atIdx < 0) return null;
  const query = before.slice(atIdx + 1);
  if (/[\s\r\n]/.test(query)) return null;
  if (atIdx > 0) {
    const prev = before[atIdx - 1] ?? "";
    if (/[A-Za-z0-9._+-]/.test(prev)) return null;
  }
  return { start: atIdx, end: cursor, query };
}

export function removeAtMentionToken(value: string, range: AtMentionMatch | null): string {
  if (!range) return value;
  const head = value.slice(0, range.start);
  const tail = value.slice(range.end);
  if (head.endsWith(" ") && tail.startsWith(" ")) {
    return head + tail.slice(1);
  }
  return head + tail;
}

export function replaceAtMentionToken(
  value: string,
  range: AtMentionMatch | null,
  insertion: string,
): string {
  if (!range) {
    return value ? `${value.trimEnd()} ${insertion} ` : `${insertion} `;
  }
  const head = value.slice(0, range.start);
  const tail = value.slice(range.end);
  const sep = tail.startsWith(" ") ? "" : " ";
  return `${head}${insertion}${sep}${tail}`;
}

export type MentionTab = "all" | "media" | "doc" | "account";

export interface MentionOption {
  id: string;
  kind: "media" | "doc" | "account";
  label: string;
  sublabel: string;
  platform?: string;
  mediaKind?: LocalMediaItem["kind"];
  mediaItem?: LocalMediaItem;
  insertion: string;
}

export interface AtMentionPopoverProps {
  open: boolean;
  query: string;
  cloudWorkspaceId: string | null;
  mediaItems: LocalMediaItem[];
  mediaFileUrl: (item: LocalMediaItem) => string;
  selectedIds: ReadonlySet<string>;
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onItemsChange: (items: MentionOption[]) => void;
  onSelect: (item: MentionOption) => void;
  onChooseLocalDir: () => void;
  onClose: () => void;
}

export function AtMentionPopover({
  open,
  query,
  cloudWorkspaceId,
  mediaItems,
  mediaFileUrl,
  selectedIds,
  activeIndex,
  onActiveIndexChange,
  onItemsChange,
  onSelect,
  onChooseLocalDir,
  onClose,
}: AtMentionPopoverProps) {
  const [tab, setTab] = useState<MentionTab>("all");
  const [docs, setDocs] = useState<KnowledgeDocItem[]>([]);
  const [accounts, setAccounts] = useState<SocialConnection[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);

  useEffect(() => {
    if (!open || !cloudWorkspaceId) return;
    let cancelled = false;
    setLoadingCloud(true);
    void Promise.all([
      knowledgeApi.list(null, cloudWorkspaceId).catch(() => [] as KnowledgeDocItem[]),
      connectionsApi
        .listForWorkspace(null, cloudWorkspaceId)
        .then((r) => r.connections.filter((c) => !c.disabled))
        .catch(() => [] as SocialConnection[]),
    ]).then(([kbList, connList]) => {
      if (cancelled) return;
      setDocs(kbList);
      setAccounts(connList);
      setLoadingCloud(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, cloudWorkspaceId]);

  const items = useMemo<MentionOption[]>(() => {
    const q = query.trim().toLowerCase();
    const list: MentionOption[] = [];

    if (tab === "all" || tab === "media") {
      for (const m of mediaItems) {
        const hay = `${m.name} ${m.relativePath}`.toLowerCase();
        if (q && !hay.includes(q)) continue;
        list.push({
          id: `media:${m.path}`,
          kind: "media",
          label: m.name,
          sublabel: m.relativePath,
          mediaKind: m.kind,
          mediaItem: m,
          insertion: `@${m.relativePath}`,
        });
      }
    }

    if (tab === "all" || tab === "account") {
      for (const a of accounts) {
        const label = a.alias?.trim() || a.displayName || a.username || a.platform;
        const handle = a.username ? `@${a.username.replace(/^@/, "")}` : a.platform;
        const hay = `${label} ${handle} ${a.platform}`.toLowerCase();
        if (q && !hay.includes(q)) continue;
        list.push({
          id: `acc:${a.connectionId}`,
          kind: "account",
          label,
          sublabel: `${a.platform} · ${handle}`,
          platform: a.platform,
          insertion: `@${label}(${a.platform}, connectionId:${a.connectionId})`,
        });
      }
    }

    if (tab === "all" || tab === "doc") {
      for (const d of docs) {
        const hay = `${d.title} ${d.filename} ${d.summary ?? ""}`.toLowerCase();
        if (q && !hay.includes(q)) continue;
        list.push({
          id: `doc:${d.filename}`,
          kind: "doc",
          label: d.title || d.filename,
          sublabel: `.lumi/knowledge/${d.filename}`,
          insertion: `@.lumi/knowledge/${d.filename}`,
        });
      }
    }

    return list.slice(0, 30);
  }, [tab, query, mediaItems, accounts, docs]);

  useEffect(() => {
    onItemsChange(items);
  }, [items, onItemsChange]);

  if (!open) return null;

  const tabs: Array<{ id: MentionTab; label: string; count: number }> = [
    { id: "all", label: "全部", count: mediaItems.length + accounts.length + docs.length },
    { id: "media", label: "素材", count: mediaItems.length },
    { id: "account", label: "账号", count: accounts.length },
    { id: "doc", label: "知识库", count: docs.length },
  ];

  return (
    <div className="mx-auto mb-2 max-w-[820px] overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setTab(t.id);
                onActiveIndexChange(0);
              }}
              className={`cursor-pointer rounded-md px-2 py-0.5 transition-colors ${
                tab === t.id
                  ? "bg-muted font-medium text-foreground"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              }`}
            >
              {t.label}
              <span className="ml-1 text-[10px] opacity-70 tabular-nums">{t.count}</span>
            </button>
          ))}
          {loadingCloud && <Loader2 className="ml-1 size-3 animate-spin text-muted-foreground" />}
        </div>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClose}
          className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="max-h-60 divide-y divide-border/50 overflow-y-auto">
        {items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-6 text-center text-xs text-muted-foreground">
            <span>
              {query
                ? `没找到匹配 “${query}” 的素材、账号或知识库`
                : "当前空间还没有可引用的本地素材、账号或知识库"}
            </span>
            {mediaItems.length === 0 && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onChooseLocalDir}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-xs text-foreground hover:bg-muted"
              >
                <FolderOpen className="size-3.5" />
                选择本地素材文件夹
              </button>
            )}
          </div>
        ) : (
          items.map((item, idx) => {
            const active = idx === activeIndex;
            return (
              <button
                key={item.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => onActiveIndexChange(idx)}
                onClick={() => onSelect(item)}
                className={`flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-left transition-colors ${
                  active ? "bg-muted" : "hover:bg-muted/60"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {item.kind === "media" && item.mediaItem && item.mediaKind === "image" ? (
                    <img
                      src={mediaFileUrl(item.mediaItem)}
                      alt={item.label}
                      loading="lazy"
                      className="size-8 shrink-0 rounded-md border border-border/60 object-cover"
                    />
                  ) : item.kind === "media" && item.mediaItem && item.mediaKind === "video" ? (
                    <div className="relative size-8 shrink-0 overflow-hidden rounded-md bg-foreground/90">
                      <video
                        src={`${mediaFileUrl(item.mediaItem)}#t=0.1`}
                        muted
                        playsInline
                        preload="metadata"
                        className="size-full object-cover"
                      >
                        <track kind="captions" />
                      </video>
                      <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                        <Play className="size-3 fill-white text-white" />
                      </span>
                    </div>
                  ) : (
                    <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted/70 text-muted-foreground">
                      {item.kind === "account" && item.platform ? (
                        <PlatformIcon platform={item.platform} className="size-4" />
                      ) : item.kind === "media" ? (
                        <ImageIcon className="size-4" />
                      ) : item.kind === "doc" ? (
                        <FileText className="size-4" />
                      ) : (
                        <User className="size-4" />
                      )}
                    </span>
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-foreground">{item.label}</div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {item.sublabel}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {selectedIds.has(item.id)
                    ? "已添加"
                    : item.kind === "media"
                      ? "素材"
                      : item.kind === "account"
                        ? "账号"
                        : "知识库"}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
