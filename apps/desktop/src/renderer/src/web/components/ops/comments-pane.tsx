import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Filter,
  Heart,
  Loader2,
  MessageSquare,
  Play,
  RefreshCw,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Smile,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReplyRulesDialog } from "@/components/ops/reply-rules-dialog";
import { decodeCommentHtmlEntities, TranslatedText } from "@/components/ops/translated-text";
import { PlatformIcon } from "@/components/platform-icon";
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type Caller,
  type CommentItem,
  type CommentPostItem,
  type CommentSortOrder,
  type CommentTabCounts,
  type CommentTabFilter,
  type CommentTriageCategory,
  commentsApi,
  connectionsApi,
  type Me,
  type SocialConnection,
  type WorkspaceCommentReplyRules,
} from "@/lib/api";

const SUPPORTED_PLATFORMS = new Set([
  "tiktok",
  "youtube",
  "instagram",
  "facebook",
  "threads",
  "x",
  "twitter",
  "linkedin",
]);
const HIDE_PLATFORMS = new Set(["instagram", "facebook", "threads", "tiktok"]);
const DELETE_PLATFORMS = new Set(["instagram", "facebook", "youtube", "tiktok", "linkedin"]);

const PLATFORM_ORDER = ["tiktok", "instagram", "youtube", "facebook", "threads", "x", "linkedin"];

const PLATFORM_LABELS: Record<string, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  facebook: "Facebook",
  threads: "Threads",
  x: "X",
  twitter: "X",
  linkedin: "LinkedIn",
};

const COMMENT_TABS: { key: CommentTabFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "pending", label: "待处理" },
  { key: "auto", label: "已自动处理" },
  { key: "hidden", label: "已隐藏" },
];

const TRIAGE_LABELS: Record<CommentTriageCategory, string> = {
  praise: "好评",
  emoji: "互动",
  negative: "负面",
  question: "提问",
  other: "其他",
};

const SORT_OPTIONS: { key: CommentSortOrder; label: string }[] = [
  { key: "newest", label: "最新" },
  { key: "oldest", label: "最早" },
  { key: "popular", label: "最多赞" },
];

const EMOJI_ROWS: [string, string[]][] = [
  ["常用", ["🙏", "😊", "🔥", "👍", "😂", "🎉", "👏", "💯"]],
  ["更多", ["😍", "🤩", "😎", "🙌", "💪", "✨", "👀", "🥰"]],
];

function normPlatform(p: string): string {
  const s = p.trim().toLowerCase();
  return s === "twitter" ? "x" : s;
}

function platformLabel(p: string): string {
  const k = normPlatform(p);
  return PLATFORM_LABELS[k] ?? (p ? p.charAt(0).toUpperCase() + p.slice(1) : "其他");
}

function safeHttpUrl(raw?: string | null): string {
  if (!raw) return "";
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

function accountDisplayName(c: SocialConnection): string {
  return (
    c.alias?.trim() ||
    c.displayName?.trim() ||
    c.username?.trim() ||
    `${platformLabel(c.platform)} 账号`
  );
}

function formatTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec >= 0 && diffSec < 60) return "刚刚";
  if (diffSec >= 60 && diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec >= 3600 && diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

function formatShortDate(iso: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

function compactNum(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, "")}万`;
  return n.toLocaleString();
}

const AVATAR_TONES = [
  "bg-[var(--plat-youtube)]/85",
  "bg-[var(--plat-facebook)]/90",
  "bg-[var(--plat-threads)]/85",
  "bg-[var(--tide)]/85",
  "bg-[var(--harbor)]/85",
  "bg-[var(--beacon)]/85",
];

function UserAvatar({ name, avatarUrl }: { name: string; avatarUrl?: string }) {
  const safe = safeHttpUrl(avatarUrl);
  const [failedUrl, setFailedUrl] = useState("");
  const imgFailed = Boolean(safe) && failedUrl === safe;
  const clean = (name || "?").replace(/^@+/, "").trim() || "?";
  const hash = Array.from(clean).reduce((h, ch) => h + ch.charCodeAt(0), 0);
  const tone = AVATAR_TONES[hash % AVATAR_TONES.length] ?? "bg-[var(--harbor)]/85";

  if (safe && !imgFailed) {
    return (
      <span className="block size-7 shrink-0 overflow-hidden rounded-full bg-muted">
        <img
          src={safe}
          alt={clean}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="block size-full object-cover"
          onError={() => setFailedUrl(safe)}
        />
      </span>
    );
  }
  return (
    <span
      className={`grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-white uppercase ${tone}`}
    >
      {Array.from(clean)[0]}
    </span>
  );
}

function AccountAvatar({ conn }: { conn: SocialConnection }) {
  const safe = safeHttpUrl(conn.avatarUrl);
  const [failedUrl, setFailedUrl] = useState("");
  const failed = Boolean(safe) && failedUrl === safe;
  const label = accountDisplayName(conn);
  if (safe && !failed) {
    return (
      <span className="block size-8 shrink-0 overflow-hidden rounded-lg bg-muted">
        <img
          src={safe}
          alt={label}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="block size-full object-cover"
          onError={() => setFailedUrl(safe)}
        />
      </span>
    );
  }
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-xs font-semibold text-muted-foreground uppercase">
      {Array.from(label.replace(/^@+/, ""))[0] ?? "?"}
    </span>
  );
}

function PostThumb({ url }: { url?: string }) {
  const safe = safeHttpUrl(url);
  const [failedUrl, setFailedUrl] = useState("");
  const failed = Boolean(safe) && failedUrl === safe;
  if (safe && !failed) {
    return (
      <img
        src={safe}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        className="h-9 w-7 shrink-0 rounded-md bg-muted object-cover"
        onError={() => setFailedUrl(safe)}
      />
    );
  }
  return (
    <span className="grid h-9 w-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
      <Play className="size-2.5 fill-current" />
    </span>
  );
}

function EmojiPicker({
  onPick,
  disabled,
}: {
  onPick: (emoji: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label="插入表情"
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          <Smile className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        {EMOJI_ROWS.map(([label, list]) => (
          <div key={label}>
            <div className="px-1 pt-1 text-[11px] text-muted-foreground">{label}</div>
            <div className="grid grid-cols-8">
              {list.map((e) => (
                <button
                  key={e}
                  type="button"
                  onClick={() => {
                    onPick(e);
                    setOpen(false);
                  }}
                  className="grid size-8 cursor-pointer place-items-center rounded-md text-lg hover:bg-muted"
                >
                  {e}
                </button>
              ))}
            </div>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function BlockWordsDialog({
  open,
  onOpenChange,
  words,
  blockedTotal,
  canEdit,
  onSave,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  words: string[];
  blockedTotal: number;
  canEdit: boolean;
  onSave: (nextWords: string[]) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string[]>(words);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(words);
      setInput("");
    }
  }, [open, words]);

  const addInputWords = () => {
    const pieces = input
      .split(/[\n,，、;；]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (pieces.length === 0) return;
    const seen = new Set(draft.map((w) => w.normalize("NFKC").toLowerCase()));
    const next = [...draft];
    for (const p of pieces) {
      const k = p.normalize("NFKC").toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        next.push(p);
      }
    }
    setDraft(next);
    setInput("");
  };

  const handleSave = async () => {
    let next = draft;
    if (input.trim()) {
      const pieces = input
        .split(/[\n,，、;；]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const seen = new Set(next.map((w) => w.normalize("NFKC").toLowerCase()));
      next = [...next];
      for (const p of pieces) {
        const k = p.normalize("NFKC").toLowerCase();
        if (!seen.has(k)) {
          seen.add(k);
          next.push(p);
        }
      }
    }
    setSaving(true);
    try {
      const ok = await onSave(next);
      if (ok) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>评论屏蔽词</DialogTitle>
          <DialogDescription>
            含屏蔽词的评论在列表和未读计数中自动隐藏（当前已过滤 {blockedTotal}{" "}
            条）。删掉词后原评论会立刻恢复显示。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {canEdit && (
            <div className="flex gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addInputWords();
                  }
                }}
                placeholder="输入屏蔽词，逗号或回车分隔"
                className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-[13px] outline-none focus:ring-2 focus:ring-ring/30"
              />
              <Button size="sm" variant="outline" onClick={addInputWords}>
                添加
              </Button>
            </div>
          )}
          <div className="max-h-48 overflow-y-auto rounded-xl border border-border/80 bg-muted/30 p-3">
            {draft.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">还没有设置屏蔽词</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {draft.map((w) => (
                  <span
                    key={w}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs text-foreground"
                  >
                    {w}
                    {canEdit && (
                      <button
                        type="button"
                        aria-label={`移除 ${w}`}
                        onClick={() => setDraft((prev) => prev.filter((item) => item !== w))}
                        className="cursor-pointer text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          {canEdit && (
            <Button size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? "保存中…" : "保存"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface PostsCacheState {
  loading?: boolean;
  loadingMore?: boolean;
  error?: string;
  posts: CommentPostItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

interface SelectedPostTarget {
  connectionId: string;
  postId: string;
  title: string;
  url: string;
  thumbnail: string;
}

export interface CommentsPaneProps {
  identity: Caller;
  role: Me["role"];
  workspaceId: string;
  onGoAccounts: () => void;
  onToast: (message: string) => void;
  onBadgeCountChange?: (count: number) => void;
}

export function CommentsPane({
  identity,
  role,
  workspaceId,
  onGoAccounts,
  onToast,
  onBadgeCountChange,
}: CommentsPaneProps) {
  const canWrite = role !== "viewer";
  const canSign = role !== "viewer";

  const [connections, setConnections] = useState<SocialConnection[]>([]);
  const [connsLoading, setConnsLoading] = useState(true);

  const [platform, setPlatform] = useState("");
  /** 选中的账号 connectionId; "" 表示最新评论(全部或当前平台) */
  const [activeConnId, setActiveConnId] = useState("");
  /** 选中的帖子; null 表示「最新评论」或该账号全部评论 */
  const [selectedPost, setSelectedPost] = useState<SelectedPostTarget | null>(null);
  const selectedPostRef = useRef<SelectedPostTarget | null>(null);
  selectedPostRef.current = selectedPost;

  const [postsByConn, setPostsByConn] = useState<Record<string, PostsCacheState>>({});
  const postsByConnRef = useRef<Record<string, PostsCacheState>>({});
  postsByConnRef.current = postsByConn;

  const [showZeroByConn, setShowZeroByConn] = useState<Record<string, boolean>>({});

  const [tab, setTab] = useState<CommentTabFilter>("all");
  const [sort, setSort] = useState<CommentSortOrder>("newest");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);

  const [comments, setComments] = useState<CommentItem[]>([]);
  const [counts, setCounts] = useState<CommentTabCounts>({
    all: 0,
    pending: 0,
    auto: 0,
    replied: 0,
    hidden: 0,
  });
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [pendingByConn, setPendingByConn] = useState<Record<string, number>>({});
  const [blockedTotal, setBlockedTotal] = useState(0);
  const [blockWords, setBlockWords] = useState<string[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [pullingPost, setPullingPost] = useState(false);
  const [pullSkippedHint, setPullSkippedHint] = useState<string | null>(null);

  const [replyingId, setReplyingId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [moderatingId, setModeratingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CommentItem | null>(null);
  const [blockDialogOpen, setBlockDialogOpen] = useState(false);
  const [rulesDialogOpen, setRulesDialogOpen] = useState(false);
  const [replyRules, setReplyRules] = useState<WorkspaceCommentReplyRules | null>(null);
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(() => new Set());
  const [translatingReplyKeys, setTranslatingReplyKeys] = useState<Set<string>>(() => new Set());

  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  const feedSeqRef = useRef(0);
  const pullSeqRef = useRef(0);
  const seenInflightRef = useRef(false);
  /** 按评论保存当前回复的幂等键:同文案失败重试复用同一把 key,发送成功或改文案后换新 key。 */
  const replyKeysRef = useRef<Record<string, { text: string; key: string }>>({});

  const supportedConnections = useMemo(
    () =>
      connections
        .filter((c) => SUPPORTED_PLATFORMS.has(normPlatform(c.platform)) && !c.disabled)
        .sort((a, b) => {
          const ia = PLATFORM_ORDER.indexOf(normPlatform(a.platform));
          const ib = PLATFORM_ORDER.indexOf(normPlatform(b.platform));
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        }),
    [connections],
  );

  const connById = useMemo(
    () => new Map(supportedConnections.map((c) => [c.connectionId, c])),
    [supportedConnections],
  );

  const platforms = useMemo(() => {
    const present = new Set(supportedConnections.map((c) => normPlatform(c.platform)));
    return PLATFORM_ORDER.filter((p) => present.has(p));
  }, [supportedConnections]);

  const visibleConnections = useMemo(
    () =>
      platform
        ? supportedConnections.filter((c) => normPlatform(c.platform) === platform)
        : supportedConnections,
    [platform, supportedConnections],
  );

  // 工作区活跃心跳(5 分钟节流),供后台新评论巡检判断工作区是否活跃
  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    const beat = () => {
      if (!cancelled) void commentsApi.touchActivity(identity, workspaceId).catch(() => {});
    };
    beat();
    const timer = setInterval(beat, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [identity, workspaceId]);

  // 加载工作区社媒账号列表
  useEffect(() => {
    let cancelled = false;
    setConnsLoading(true);
    setPlatform("");
    setActiveConnId("");
    setSelectedPost(null);
    setPostsByConn({});
    setShowZeroByConn({});
    setReplyingId("");
    setPullSkippedHint(null);
    setComments([]);
    setUnreadTotal(0);
    setTranslatingIds(new Set());
    setTranslatingReplyKeys(new Set());
    seenInflightRef.current = false;

    connectionsApi
      .listForWorkspace(identity, workspaceId)
      .then((res) => {
        if (!cancelled) setConnections(res.connections);
      })
      .catch((err) => {
        if (!cancelled) onToast(err instanceof Error ? err.message : "读取账号列表失败");
      })
      .finally(() => {
        if (!cancelled) setConnsLoading(false);
      });

    commentsApi
      .getRules(identity, workspaceId)
      .then((res) => {
        if (!cancelled) setReplyRules(res.rules);
      })
      .catch(() => {
        if (!cancelled) setReplyRules(null);
      });
    return () => {
      cancelled = true;
    };
  }, [identity, onToast, workspaceId]);

  const enabledRulesCount = useMemo(() => {
    if (!replyRules) return 0;
    return supportedConnections.filter(
      (c) => replyRules.enabledByConnection[c.connectionId] === true,
    ).length;
  }, [replyRules, supportedConnections]);

  const loadFeed = useCallback(
    async (opts?: { silent?: boolean; markSeenIfLatest?: boolean }) => {
      const seq = ++feedSeqRef.current;
      if (!opts?.silent) setLoadingList(true);
      try {
        const res = await commentsApi.list(identity, workspaceId, {
          platform: platform || undefined,
          connectionId: activeConnId || undefined,
          postId: selectedPost?.postId || undefined,
          tab,
          q: debouncedQ || undefined,
          sort,
          limit: 100,
        });
        if (seq !== feedSeqRef.current || workspaceIdRef.current !== workspaceId) return;
        setComments(res.comments);
        setCounts(res.counts);
        setUnreadTotal(res.unreadTotal);
        setPendingByConn(res.pendingByConnection);
        setBlockedTotal(res.blockedTotal);
        setBlockWords(res.blockWords);

        const totalPending = Object.values(res.pendingByConnection).reduce((a, b) => a + b, 0);
        onBadgeCountChange?.(res.unreadTotal > 0 ? res.unreadTotal : totalPending);

        // 仅具备写权限的成员在打开「最新评论」且存在未读时推进共享已读水位,成功后清零角标与左侧「N 新」
        if (
          canWrite &&
          opts?.markSeenIfLatest &&
          !selectedPost &&
          res.unreadTotal > 0 &&
          !seenInflightRef.current
        ) {
          seenInflightRef.current = true;
          void commentsApi
            .markSeen(identity, workspaceId)
            .then(() => {
              if (workspaceIdRef.current !== workspaceId) return;
              setUnreadTotal(0);
              onBadgeCountChange?.(totalPending);
            })
            .catch(() => {})
            .finally(() => {
              seenInflightRef.current = false;
            });
        }
      } catch (err) {
        if (seq === feedSeqRef.current && workspaceIdRef.current === workspaceId) {
          onToast(err instanceof Error ? err.message : "读取评论失败");
        }
      } finally {
        if (seq === feedSeqRef.current && workspaceIdRef.current === workspaceId) {
          setLoadingList(false);
        }
      }
    },
    [
      activeConnId,
      canWrite,
      debouncedQ,
      identity,
      onBadgeCountChange,
      onToast,
      platform,
      selectedPost,
      sort,
      tab,
      workspaceId,
    ],
  );

  useEffect(() => {
    void loadFeed({ markSeenIfLatest: !activeConnId && !selectedPost });
  }, [activeConnId, loadFeed, selectedPost]);

  const setPostsStateFor = useCallback((connId: string, next: PostsCacheState) => {
    setPostsByConn((prev) => {
      const updated = { ...prev, [connId]: next };
      postsByConnRef.current = updated;
      return updated;
    });
  }, []);

  const loadPostsForConn = useCallback(
    async (connId: string) => {
      setPostsStateFor(connId, {
        loading: true,
        posts: [],
        nextCursor: null,
        hasMore: false,
      });
      try {
        const res = await commentsApi.listPosts(identity, workspaceId, connId);
        if (workspaceIdRef.current !== workspaceId) return;
        setPostsStateFor(connId, {
          posts: res.posts,
          nextCursor: res.nextCursor,
          hasMore: res.hasMore,
        });
      } catch (err) {
        if (workspaceIdRef.current !== workspaceId) return;
        setPostsStateFor(connId, {
          error: err instanceof Error ? err.message : "帖子没拉到，稍后再试",
          posts: [],
          nextCursor: null,
          hasMore: false,
        });
      }
    },
    [identity, setPostsStateFor, workspaceId],
  );

  /** 再次展开同一账号时先展示缓存,后台静默刷新第一页(期间被重载、翻页或切工作区就不覆盖)。 */
  const refreshPostsSilently = useCallback(
    async (connId: string) => {
      const before = postsByConnRef.current[connId];
      if (!before || before.loading || before.loadingMore) return;
      try {
        const res = await commentsApi.listPosts(identity, workspaceId, connId);
        if (workspaceIdRef.current !== workspaceId) return;
        const current = postsByConnRef.current[connId];
        if (current !== before || current.loadingMore) return;
        setPostsStateFor(connId, {
          posts: res.posts,
          nextCursor: res.nextCursor,
          hasMore: res.hasMore,
        });
      } catch {
        /* 缓存可用时静默忽略后台刷新错误 */
      }
    },
    [identity, setPostsStateFor, workspaceId],
  );

  const loadMorePosts = async (connId: string) => {
    const st = postsByConnRef.current[connId];
    if (!st || st.loading || st.loadingMore || !st.hasMore || !st.nextCursor) return;
    setPostsStateFor(connId, { ...st, loadingMore: true });
    try {
      const res = await commentsApi.listPosts(identity, workspaceId, connId, st.nextCursor);
      if (workspaceIdRef.current !== workspaceId) return;
      const seen = new Set(st.posts.map((p) => p.postId));
      const fresh = res.posts.filter((p) => !seen.has(p.postId));
      setPostsStateFor(connId, {
        posts: [...st.posts, ...fresh],
        nextCursor: res.nextCursor,
        hasMore: res.hasMore,
      });
    } catch (err) {
      if (workspaceIdRef.current !== workspaceId) return;
      setPostsStateFor(connId, { ...st, loadingMore: false });
      onToast(err instanceof Error ? err.message : "加载更多帖子失败");
    }
  };

  const handleToggleAccount = (conn: SocialConnection) => {
    const isSameOpen = activeConnId === conn.connectionId && !selectedPost;
    if (isSameOpen) {
      setActiveConnId("");
      setSelectedPost(null);
      setComments([]);
      return;
    }
    setActiveConnId(conn.connectionId);
    setSelectedPost(null);
    setComments([]);
    setPullSkippedHint(null);
    if (!(conn.connectionId in postsByConnRef.current)) {
      void loadPostsForConn(conn.connectionId);
    } else {
      void refreshPostsSilently(conn.connectionId);
    }
  };

  /** 按帖按需拉取评论(递增序号 + 当前帖双校验,防止 A→B→A 或跨工作区晚到响应覆写)。 */
  const pullPostComments = useCallback(
    async (target: SelectedPostTarget) => {
      if (!canWrite) return;
      const seq = ++pullSeqRef.current;
      const key = `${target.connectionId}:${target.postId}`;
      const stillCurrent = () =>
        seq === pullSeqRef.current &&
        workspaceIdRef.current === workspaceId &&
        selectedPostRef.current !== null &&
        `${selectedPostRef.current.connectionId}:${selectedPostRef.current.postId}` === key;

      const conn = connById.get(target.connectionId);
      // 传真实平台 handle(绝不传用户备注 alias,避免污染本号自评过滤口径)
      const realHandle = conn?.username?.trim() || conn?.displayName?.trim() || undefined;
      setPullingPost(true);
      setPullSkippedHint(null);
      try {
        const res = await commentsApi.pull(identity, workspaceId, {
          connectionId: target.connectionId,
          postId: target.postId,
          postTitle: target.title,
          postUrl: target.url,
          postThumbnail: target.thumbnail,
          accountHandle: realHandle,
        });
        if (!stillCurrent()) return;
        if (res.skipped === "NO_RECENT_X_VIDEO") {
          setPullSkippedHint("该 X 账号近 7 天没有经平台发过视频，已跳过自动扫描以节省额度");
        }
        await loadFeed({ silent: true });
      } catch (err) {
        if (stillCurrent()) {
          onToast(err instanceof Error ? err.message : "拉取评论失败，已展示已存记录");
        }
      } finally {
        if (stillCurrent() || !selectedPostRef.current) setPullingPost(false);
      }
    },
    [canWrite, connById, identity, loadFeed, onToast, workspaceId],
  );

  const handleSelectPost = (connId: string, post: CommentPostItem) => {
    const target: SelectedPostTarget = {
      connectionId: connId,
      postId: post.postId,
      title: post.title || `帖子 ${post.postId.slice(0, 12)}`,
      url: post.url,
      thumbnail: post.thumbnail,
    };
    setActiveConnId(connId);
    setSelectedPost(target);
    selectedPostRef.current = target;
    setComments([]);
    setReplyingId("");
    setPullSkippedHint(null);
    if (canWrite) void pullPostComments(target);
  };

  const handleJumpToCommentPost = (c: CommentItem) => {
    if (!c.postId) return;
    const target: SelectedPostTarget = {
      connectionId: c.connectionId,
      postId: c.postId,
      title: c.postTitle || `帖子 ${c.postId.slice(0, 12)}`,
      url: c.postUrl,
      thumbnail: c.postThumbnail,
    };
    setActiveConnId(c.connectionId);
    setSelectedPost(target);
    selectedPostRef.current = target;
    setComments([]);
    setReplyingId("");
    if (!(c.connectionId in postsByConnRef.current)) {
      void loadPostsForConn(c.connectionId);
    }
    if (canWrite) void pullPostComments(target);
  };

  const replaceLocalComment = (updated: CommentItem) => {
    setComments((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  };

  const handleOpenReply = (c: CommentItem, initialText?: string) => {
    setReplyingId(c.id);
    setDrafts((prev) => {
      if (initialText !== undefined) return { ...prev, [c.id]: initialText };
      if (Object.hasOwn(prev, c.id)) return prev;
      return { ...prev, [c.id]: c.draftReply ?? "" };
    });
  };

  const handleGenerateDraft = async (c: CommentItem) => {
    if (generatingId) return;
    setGeneratingId(c.id);
    try {
      const res = await commentsApi.generateDraft(identity, workspaceId, c.id);
      if (res.comment) {
        replaceLocalComment(res.comment);
        setDrafts((prev) => ({ ...prev, [c.id]: res.comment.draftReply ?? "" }));
        setReplyingId(c.id);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "草稿生成失败，请直接手动写");
    } finally {
      setGeneratingId(null);
    }
  };

  const handleTranslateComment = async (c: CommentItem) => {
    if (!canWrite || translatingIds.has(c.id)) return;
    const currentWs = workspaceId;
    setTranslatingIds((prev) => new Set(prev).add(c.id));
    try {
      const res = await commentsApi.translate(identity, currentWs, [c.id]);
      if (workspaceIdRef.current !== currentWs) return;
      const zh = res.translations?.[c.id];
      if (zh) {
        setComments((prev) =>
          prev.map((item) => (item.id === c.id ? { ...item, textZh: zh } : item)),
        );
      } else {
        onToast("没拿到翻译结果，稍后再试");
      }
    } catch (err) {
      if (workspaceIdRef.current === currentWs) {
        onToast(err instanceof Error ? err.message : "翻译失败，稍后再试");
      }
    } finally {
      if (workspaceIdRef.current === currentWs) {
        setTranslatingIds((prev) => {
          const next = new Set(prev);
          next.delete(c.id);
          return next;
        });
      }
    }
  };

  const handleTranslateReply = async (c: CommentItem, replyIndex: number) => {
    const key = `${c.id}:${replyIndex}`;
    if (!canWrite || translatingReplyKeys.has(key)) return;
    const currentWs = workspaceId;
    setTranslatingReplyKeys((prev) => new Set(prev).add(key));
    try {
      const res = await commentsApi.translateReply(identity, currentWs, c.id, replyIndex);
      if (workspaceIdRef.current !== currentWs) return;
      if (res.textZh) {
        setComments((prev) =>
          prev.map((item) => {
            if (item.id !== c.id) return item;
            const nextReplies = item.replies.map((rep, idx) =>
              idx === replyIndex ? { ...rep, textZh: res.textZh } : rep,
            );
            return { ...item, replies: nextReplies };
          }),
        );
      }
    } catch (err) {
      if (workspaceIdRef.current === currentWs) {
        onToast(err instanceof Error ? err.message : "翻译失败，稍后再试");
      }
    } finally {
      if (workspaceIdRef.current === currentWs) {
        setTranslatingReplyKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }
  };

  const handleSubmitReply = async (c: CommentItem) => {
    const text = (drafts[c.id] ?? "").trim();
    if (!text) {
      onToast("请先输入回复内容");
      return;
    }
    const prevKey = replyKeysRef.current[c.id];
    const idempotencyKey =
      prevKey && prevKey.text === text
        ? prevKey.key
        : `cmt_rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    replyKeysRef.current[c.id] = { text, key: idempotencyKey };
    setSubmittingId(c.id);
    try {
      await commentsApi.reply(identity, workspaceId, c.id, text, idempotencyKey);
      delete replyKeysRef.current[c.id];
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[c.id];
        return next;
      });
      setReplyingId("");
      onToast("回复已发送到平台");
      await loadFeed({ silent: true });
    } catch (err) {
      onToast(err instanceof Error ? err.message : "发送回复失败，请稍后重试");
    } finally {
      setSubmittingId(null);
    }
  };

  const handleModerate = async (c: CommentItem, action: "hide" | "unhide" | "delete") => {
    setModeratingId(c.id);
    try {
      await commentsApi.moderate(identity, workspaceId, c.id, action);
      if (action === "delete" && replyingId === c.id) setReplyingId("");
      onToast(action === "delete" ? "评论已删除" : action === "hide" ? "评论已隐藏" : "已取消隐藏");
      await loadFeed({ silent: true });
    } catch (err) {
      onToast(err instanceof Error ? err.message : "评论操作失败，请稍后重试");
    } finally {
      setModeratingId(null);
      setDeleteTarget(null);
    }
  };

  const handleToggleIgnore = async (c: CommentItem, ignored: boolean) => {
    setModeratingId(c.id);
    try {
      await commentsApi.setIgnored(identity, workspaceId, c.id, ignored);
      if (ignored && replyingId === c.id) setReplyingId("");
      onToast(ignored ? "已标记为不用回" : "已恢复为待处理");
      await loadFeed({ silent: true });
    } catch (err) {
      onToast(err instanceof Error ? err.message : "状态修改失败");
    } finally {
      setModeratingId(null);
    }
  };

  const handleSaveBlockWords = async (nextWords: string[]): Promise<boolean> => {
    try {
      const res = await commentsApi.updateBlockWords(identity, workspaceId, nextWords);
      setBlockWords(res.words);
      onToast("屏蔽词已保存");
      await loadFeed({ silent: true });
      return true;
    } catch (err) {
      onToast(err instanceof Error ? err.message : "保存屏蔽词失败，请稍后重试");
      return false;
    }
  };

  const visibleComments = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return comments;
    return comments.filter((c) =>
      `${c.author} ${decodeCommentHtmlEntities(c.text)} ${c.textZh ?? ""} ${c.postTitle}`
        .toLowerCase()
        .includes(needle),
    );
  }, [comments, q]);

  if (connsLoading) {
    return (
      <div className="soft-card flex min-h-[420px] items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载社媒账号…
      </div>
    );
  }

  if (supportedConnections.length === 0) {
    return (
      <div className="soft-card flex min-h-[420px] flex-col items-center justify-center gap-3 px-6 py-12 text-center">
        <span className="grid size-11 place-items-center rounded-xl bg-muted text-muted-foreground">
          <MessageSquare className="size-5" />
        </span>
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-foreground">还没有可管理评论的社媒账号</h2>
          <p className="max-w-sm text-xs text-muted-foreground">
            绑定 TikTok、Instagram、YouTube、Facebook、Threads、X 或 LinkedIn
            账号后，即可在这里查看与回复评论。
          </p>
        </div>
        <Button size="sm" onClick={onGoAccounts}>
          前往账号页绑定
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="comments-pane">
      {/* 顶部平台筛选 Pill 条(对齐原型) */}
      {platforms.length > 1 && (
        <fieldset
          className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
          aria-label="按平台筛选"
        >
          {["", ...platforms].map((p) => {
            const active = platform === p;
            return (
              <button
                key={p || "all"}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setPlatform(p);
                  setActiveConnId("");
                  setSelectedPost(null);
                  setPullSkippedHint(null);
                }}
                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] font-medium transition-colors ${
                  active
                    ? "border-foreground bg-foreground text-background"
                    : "border-border/80 bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                }`}
              >
                {p && <PlatformIcon platform={p} className="size-3.5" />}
                {p ? platformLabel(p) : "全部平台"}
              </button>
            );
          })}
        </fieldset>
      )}

      {/* 双栏主卡片(对齐原型 OpsView.tsx CommentsPane) */}
      <div className="soft-card grid min-h-[580px] overflow-hidden md:grid-cols-[276px_minmax(0,1fr)]">
        {/* 左栏:最新评论 + 账号手风琴 → 帖子列表 */}
        <aside className="flex flex-col divide-y divide-border/60 border-b border-border/60 md:border-r md:border-b-0">
          <button
            type="button"
            onClick={() => {
              setActiveConnId("");
              setSelectedPost(null);
              setPullSkippedHint(null);
            }}
            className={`flex cursor-pointer items-center gap-2.5 px-4 py-3 text-left text-sm font-semibold transition-colors ${
              !activeConnId && !selectedPost ? "bg-muted" : "hover:bg-muted/40"
            }`}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-card text-muted-foreground ring-1 ring-border">
              <MessageSquare className="size-4" />
            </span>
            <span>最新评论</span>
            {unreadTotal > 0 && (
              <span className="ml-auto rounded-full bg-[var(--beacon)] px-2 py-0.5 text-[11px] font-semibold text-white">
                {unreadTotal > 99 ? "99+" : unreadTotal} 新
              </span>
            )}
          </button>

          <div className="divide-y divide-border/60">
            {visibleConnections.map((conn) => {
              const isOpen = activeConnId === conn.connectionId;
              const postsState = postsByConn[conn.connectionId];
              const waitingN = pendingByConn[conn.connectionId] ?? 0;
              const posts = postsState?.posts ?? [];
              const commentedPosts = posts.filter((p) => p.comments > 0 || p.unread > 0);
              const zeroPosts = posts.filter((p) => p.comments === 0 && p.unread === 0);
              const showZero = Boolean(showZeroByConn[conn.connectionId]);

              return (
                <div key={conn.connectionId}>
                  <button
                    type="button"
                    onClick={() => handleToggleAccount(conn)}
                    className={`flex w-full cursor-pointer items-center gap-2.5 px-4 py-2.5 text-left transition-colors ${
                      isOpen && !selectedPost ? "bg-muted" : "hover:bg-muted/40"
                    }`}
                  >
                    <AccountAvatar conn={conn} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-foreground">
                        {accountDisplayName(conn)}
                      </span>
                      <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                        <PlatformIcon platform={conn.platform} className="size-3" />
                        {platformLabel(conn.platform)}
                      </span>
                    </span>
                    {waitingN > 0 && <Badge variant="warn">{waitingN}</Badge>}
                    <ChevronRight
                      className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${
                        isOpen ? "rotate-90" : ""
                      }`}
                    />
                  </button>

                  {isOpen && (
                    <div className="bg-muted/20 pb-1.5">
                      {!postsState || postsState.loading ? (
                        <div className="flex items-center gap-2 py-2.5 pr-4 pl-8 text-xs text-muted-foreground">
                          <Loader2 className="size-3 animate-spin" />
                          正在拉取帖子…
                        </div>
                      ) : postsState.error ? (
                        <div className="flex flex-wrap items-center gap-2 py-2.5 pr-4 pl-8 text-xs text-muted-foreground">
                          <span>{postsState.error}</span>
                          <button
                            type="button"
                            onClick={() => void loadPostsForConn(conn.connectionId)}
                            className="cursor-pointer rounded border border-border bg-card px-2 py-0.5 text-foreground hover:bg-muted"
                          >
                            重试
                          </button>
                        </div>
                      ) : posts.length === 0 ? (
                        <div className="py-2.5 pr-4 pl-8 text-xs text-muted-foreground">
                          这个账号还没拉到帖子
                        </div>
                      ) : (
                        <>
                          {commentedPosts.map((p) => {
                            const active =
                              selectedPost?.connectionId === conn.connectionId &&
                              selectedPost.postId === p.postId;
                            return (
                              <button
                                key={p.postId}
                                type="button"
                                onClick={() => handleSelectPost(conn.connectionId, p)}
                                className={`flex w-full cursor-pointer items-center gap-2.5 py-1.5 pr-4 pl-8 text-left transition-colors ${
                                  active ? "bg-muted" : "hover:bg-muted/40"
                                }`}
                              >
                                <PostThumb url={p.thumbnail} />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-[12.5px] text-foreground">
                                    {p.title || `帖子 ${p.postId.slice(0, 10)}`}
                                  </span>
                                  <span className="flex items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
                                    <span>{compactNum(p.comments)} 条评论</span>
                                    {p.publishedAt && <span>{formatShortDate(p.publishedAt)}</span>}
                                  </span>
                                </span>
                                {p.unread > 0 && (
                                  <span
                                    title={`${p.unread} 条新评论`}
                                    className="size-2 shrink-0 rounded-full bg-[var(--beacon)]"
                                  />
                                )}
                              </button>
                            );
                          })}

                          {zeroPosts.length > 0 && (
                            <>
                              {showZero &&
                                zeroPosts.map((p) => {
                                  const active =
                                    selectedPost?.connectionId === conn.connectionId &&
                                    selectedPost.postId === p.postId;
                                  return (
                                    <button
                                      key={p.postId}
                                      type="button"
                                      onClick={() => handleSelectPost(conn.connectionId, p)}
                                      className={`flex w-full cursor-pointer items-center gap-2.5 py-1.5 pr-4 pl-8 text-left opacity-70 transition-opacity hover:opacity-100 ${
                                        active ? "bg-muted opacity-100" : "hover:bg-muted/40"
                                      }`}
                                    >
                                      <PostThumb url={p.thumbnail} />
                                      <span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground">
                                        {p.title || `帖子 ${p.postId.slice(0, 10)}`}
                                      </span>
                                      <span className="shrink-0 text-[10.5px] text-muted-foreground">
                                        无评论
                                      </span>
                                    </button>
                                  );
                                })}
                              <button
                                type="button"
                                onClick={() =>
                                  setShowZeroByConn((prev) => ({
                                    ...prev,
                                    [conn.connectionId]: !prev[conn.connectionId],
                                  }))
                                }
                                className="mt-0.5 flex w-full cursor-pointer items-center gap-1.5 py-1.5 pr-4 pl-8 text-left text-[11.5px] text-muted-foreground hover:text-foreground"
                              >
                                <ChevronDown
                                  className={`size-3 shrink-0 transition-transform ${
                                    showZero ? "rotate-180" : ""
                                  }`}
                                />
                                <span>
                                  {showZero
                                    ? "收起无评论帖子"
                                    : `已隐藏 ${zeroPosts.length} 条无评论帖子 · 展开全部`}
                                </span>
                              </button>
                            </>
                          )}

                          {postsState.hasMore && postsState.nextCursor && (
                            <button
                              type="button"
                              disabled={postsState.loadingMore}
                              onClick={() => void loadMorePosts(conn.connectionId)}
                              className="flex w-full cursor-pointer items-center gap-1.5 py-1.5 pr-4 pl-8 text-left text-[11.5px] font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                            >
                              {postsState.loadingMore ? (
                                <>
                                  <Loader2 className="size-3 animate-spin" />
                                  加载中…
                                </>
                              ) : (
                                "加载更多帖子"
                              )}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        {/* 右栏:状态筛选 + 搜索排序 + 评论流 */}
        <section className="@container flex min-w-0 flex-col">
          {/* 顶部状态分段 + 帖子链接 / 刷新 */}
          <div className="flex flex-wrap items-center gap-2.5 border-b border-border/60 px-4 py-3">
            <span className="inline-flex overflow-hidden rounded-lg border border-border bg-border gap-px">
              {COMMENT_TABS.map((t) => {
                const active = tab === t.key;
                const num = counts[t.key];
                return (
                  <button
                    key={t.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTab(t.key)}
                    className={`cursor-pointer whitespace-nowrap px-2.5 py-1 text-xs transition-colors ${
                      active
                        ? "bg-foreground text-background"
                        : "bg-card text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t.label}
                    <span className="ml-1 tabular-nums opacity-70">{num}</span>
                  </button>
                );
              })}
            </span>

            {selectedPost && (
              <div className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground">
                <span className="shrink-0">正在看：</span>
                {safeHttpUrl(selectedPost.url) ? (
                  <a
                    href={safeHttpUrl(selectedPost.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-w-0 items-center gap-1 text-foreground underline underline-offset-2 hover:text-foreground/80"
                    title={selectedPost.title}
                  >
                    <span className="truncate">{selectedPost.title}</span>
                    <ExternalLink className="size-3 shrink-0" />
                  </a>
                ) : (
                  <span className="truncate text-foreground" title={selectedPost.title}>
                    {selectedPost.title}
                  </span>
                )}
              </div>
            )}

            <div className="ml-auto flex items-center gap-1.5">
              {selectedPost && canWrite ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs"
                  disabled={pullingPost}
                  onClick={() => void pullPostComments(selectedPost)}
                >
                  <RefreshCw className={`size-3 ${pullingPost ? "animate-spin" : ""}`} />
                  {pullingPost ? "拉取中…" : "重新拉取"}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs"
                  disabled={loadingList}
                  onClick={() => void loadFeed()}
                >
                  <RefreshCw className={`size-3 ${loadingList ? "animate-spin" : ""}`} />
                  刷新
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs"
                onClick={() => setBlockDialogOpen(true)}
              >
                <Filter className="size-3" />
                屏蔽词
                {blockWords.length > 0 && (
                  <span className="tabular-nums opacity-75">({blockWords.length})</span>
                )}
              </Button>
            </div>
          </div>

          {/* 搜索与排序工具条 */}
          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2.5">
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-muted/70 px-3 py-1.5">
              <Search className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜评论内容或作者"
                className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
              />
              {q && (
                <button
                  type="button"
                  onClick={() => setQ("")}
                  aria-label="清空搜索"
                  className="cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <div className="inline-flex h-8 items-center rounded-lg bg-muted p-0.5 text-xs">
              {SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setSort(opt.key)}
                  className={`cursor-pointer rounded-md px-2.5 py-1 transition-colors ${
                    sort === opt.key
                      ? "bg-card font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 px-3 text-xs"
              onClick={() => setRulesDialogOpen(true)}
            >
              <ShieldCheck className="size-3.5" />
              回复规则
              {enabledRulesCount > 0 && (
                <span
                  title={`已开启 ${enabledRulesCount} 个账号自动处理`}
                  className="size-1.5 rounded-full bg-[var(--tide)]"
                />
              )}
            </Button>
          </div>

          {pullSkippedHint && (
            <div className="border-b border-border/60 bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
              {pullSkippedHint}
            </div>
          )}

          {/* 评论列表 */}
          <div className="flex-1">
            {(loadingList || pullingPost) && comments.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                {pullingPost ? "正在从平台拉取评论…" : "正在加载评论…"}
              </div>
            ) : visibleComments.length === 0 ? (
              <div className="px-6 py-16 text-center text-sm text-muted-foreground">
                {q.trim()
                  ? "没有匹配的评论"
                  : tab === "hidden"
                    ? "暂无已隐藏的评论"
                    : tab === "auto"
                      ? "暂无已自动处理的评论，可在右上角「回复规则」中按账号开启"
                      : selectedPost
                        ? "这条帖子还没有评论"
                        : "还没有评论，点开左侧账号下的帖子即可按需拉取"}
              </div>
            ) : (
              visibleComments.map((c) => {
                const plat = normPlatform(c.platform);
                const canHide = canSign && HIDE_PLATFORMS.has(plat);
                const canDelete = canSign && DELETE_PLATFORMS.has(plat);
                const isOpen = replyingId === c.id;
                const draftVal = drafts[c.id] ?? "";
                const isGen = generatingId === c.id;
                const isSub = submittingId === c.id;
                const isMod = moderatingId === c.id;
                const conn = connById.get(c.connectionId);
                const acctLabel = conn
                  ? accountDisplayName(conn)
                  : c.accountHandle || platformLabel(plat);
                const isReplied = c.status === "replied";
                const isIgnored = c.status === "ignored";
                const hasPendingDraft = Boolean(c.draftReply?.trim()) && !isReplied;

                return (
                  <article
                    key={c.id}
                    className={`border-t border-border/60 px-4 py-3.5 transition-colors first:border-t-0 hover:bg-muted/25 ${
                      c.hidden || isIgnored ? "opacity-70 hover:opacity-100" : ""
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <span className="relative mt-0.5 block shrink-0">
                        <UserAvatar name={c.author || "用户"} avatarUrl={c.authorAvatar} />
                        {!c.hidden && c.unread && (
                          <span
                            title="新评论"
                            className="absolute -top-0.5 right-0 size-2 rounded-full bg-[var(--beacon)] ring-2 ring-card"
                          />
                        )}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-col gap-2 @[520px]:flex-row @[520px]:items-start @[520px]:gap-4">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span
                                className="truncate text-[13px] font-semibold text-foreground"
                                title={c.author}
                              >
                                {c.author || "匿名用户"}
                              </span>
                              <span className="shrink-0">
                                {c.timestampSource === "discovered" ? "发现于 " : ""}
                                {formatTime(c.commentedAt)}
                              </span>
                              {c.likes > 0 && (
                                <span
                                  className="inline-flex shrink-0 items-center gap-1 tabular-nums"
                                  title={`${c.likes} 个赞`}
                                >
                                  <Heart className="size-3" />
                                  {compactNum(c.likes)}
                                </span>
                              )}
                              {c.triageCategory && c.triageCategory !== "other" && (
                                <Badge variant="muted">{TRIAGE_LABELS[c.triageCategory]}</Badge>
                              )}
                              {isReplied && (
                                <Badge
                                  variant={
                                    c.replies.some((r) => r.source === "auto") ? "lumi" : "ok"
                                  }
                                >
                                  {c.replies.some((r) => r.source === "auto")
                                    ? "已自动回复"
                                    : "已回复"}
                                </Badge>
                              )}
                              {isIgnored && (
                                <Badge variant="muted">
                                  {c.autoHandled ? "已自动忽略" : "不用回"}
                                </Badge>
                              )}
                              {c.hidden && (
                                <Badge variant="muted">
                                  {c.hiddenBy === "auto" ? "已自动隐藏" : "已隐藏"}
                                </Badge>
                              )}
                              {hasPendingDraft && !isOpen && (
                                <Badge variant="lumi">AI 草稿已备</Badge>
                              )}
                            </div>

                            <TranslatedText
                              original={c.text}
                              translation={c.textZh}
                              translating={translatingIds.has(c.id)}
                              onRequestTranslate={
                                canWrite ? () => void handleTranslateComment(c) : undefined
                              }
                              className="mt-1.5 text-sm leading-[1.55] text-foreground"
                            />

                            {!selectedPost && c.postId && (
                              <button
                                type="button"
                                onClick={() => handleJumpToCommentPost(c)}
                                className="mt-1.5 flex max-w-full cursor-pointer items-center gap-1.5 text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                              >
                                <PlatformIcon platform={c.platform} className="size-3.5 shrink-0" />
                                <span className="truncate">
                                  {acctLabel}
                                  {c.postTitle ? ` · ${c.postTitle}` : ""}
                                </span>
                                <ChevronRight className="size-3 shrink-0" />
                              </button>
                            )}
                          </div>

                          {/* 右侧操作按钮(仅展示当前角色与平台真实支持的操作) */}
                          {!isOpen && canSign && (
                            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                              {!c.hidden && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7 px-2.5 text-xs text-foreground"
                                  onClick={() => handleOpenReply(c, isReplied ? "" : undefined)}
                                >
                                  <Reply className="size-3.5" />
                                  {isReplied ? "补一句" : hasPendingDraft ? "看草稿" : "回复"}
                                </Button>
                              )}
                              {!c.hidden && !isReplied && (
                                <button
                                  type="button"
                                  disabled={isMod}
                                  onClick={() => void handleToggleIgnore(c, !isIgnored)}
                                  className="cursor-pointer hover:text-foreground disabled:opacity-50"
                                >
                                  {isIgnored ? "恢复待处理" : "不用回"}
                                </button>
                              )}
                              {canHide && (
                                <button
                                  type="button"
                                  disabled={isMod}
                                  onClick={() =>
                                    void handleModerate(c, c.hidden ? "unhide" : "hide")
                                  }
                                  className="cursor-pointer hover:text-foreground disabled:opacity-50"
                                >
                                  {isMod ? "处理中…" : c.hidden ? "取消隐藏" : "隐藏"}
                                </button>
                              )}
                              {canDelete && (
                                <button
                                  type="button"
                                  disabled={isMod}
                                  onClick={() => setDeleteTarget(c)}
                                  className="cursor-pointer hover:text-destructive disabled:opacity-50"
                                >
                                  删除
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {/* 已发送回复历史 */}
                        {c.replies.length > 0 && (
                          <div className="mt-3 space-y-2 border-l-2 border-border pl-3 text-[13px]">
                            {c.replies.map((rep, repIdx) => (
                              <div key={rep.replyId ?? `${rep.sentAt}-${rep.text.slice(0, 24)}`}>
                                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                    <span
                                      aria-hidden
                                      className={`grid size-4 place-items-center rounded-full text-[9px] font-semibold text-white ${
                                        rep.source === "auto"
                                          ? "bg-[var(--tide)]"
                                          : "bg-foreground text-background"
                                      }`}
                                    >
                                      {rep.source === "auto" ? "L" : "我"}
                                    </span>
                                    {rep.source === "auto"
                                      ? "Lumi 已回复"
                                      : rep.source === "ai_assisted"
                                        ? "已回复（AI 辅助）"
                                        : "你回复了"}
                                  </span>
                                  <span>{formatTime(rep.sentAt)}</span>
                                </div>
                                <TranslatedText
                                  sent
                                  original={rep.text}
                                  translation={rep.textZh}
                                  translating={translatingReplyKeys.has(`${c.id}:${repIdx}`)}
                                  onRequestTranslate={
                                    canWrite
                                      ? () => void handleTranslateReply(c, repIdx)
                                      : undefined
                                  }
                                  className="mt-0.5 text-foreground/90"
                                />
                              </div>
                            ))}
                          </div>
                        )}

                        {/* 内联回复框(支持手动输入、Emoji 与手动触发 AI 草稿) */}
                        {isOpen && canSign && (
                          <div className="mt-3 rounded-xl border border-border bg-muted/30 p-3">
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2.5 text-xs"
                                  disabled={isGen || isSub}
                                  onClick={() => void handleGenerateDraft(c)}
                                >
                                  {isGen ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <Sparkles className="size-3 text-[var(--tide)]" />
                                  )}
                                  {isGen
                                    ? "生成中…"
                                    : draftVal.trim()
                                      ? "重新生成草稿"
                                      : "AI 生成草稿"}
                                </Button>
                                {c.draftSources.length > 0 && (
                                  <span className="text-[11px] text-muted-foreground">
                                    参考：{c.draftSources.join(" · ")}
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-muted-foreground">
                                确认后将直接回复到平台
                              </span>
                            </div>
                            <textarea
                              value={draftVal}
                              onChange={(e) =>
                                setDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !isSub) {
                                  e.preventDefault();
                                  void handleSubmitReply(c);
                                }
                              }}
                              rows={3}
                              maxLength={2000}
                              placeholder="写回复内容，或点上方「AI 生成草稿」后再修改…"
                              className="w-full resize-none rounded-lg border border-border bg-card px-3 py-2 text-[13px] leading-relaxed text-foreground outline-none focus:ring-2 focus:ring-ring/30"
                            />
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <EmojiPicker
                                disabled={isSub}
                                onPick={(emoji) =>
                                  setDrafts((prev) => ({
                                    ...prev,
                                    [c.id]: `${prev[c.id] ?? ""}${emoji}`,
                                  }))
                                }
                              />
                              <div className="flex items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2.5 text-xs"
                                  disabled={isSub}
                                  onClick={() => setReplyingId("")}
                                >
                                  收起
                                </Button>
                                <Button
                                  size="sm"
                                  className="h-7 px-3 text-xs"
                                  disabled={isSub || !draftVal.trim()}
                                  onClick={() => void handleSubmitReply(c)}
                                >
                                  {isSub ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <Send className="size-3" />
                                  )}
                                  {isSub ? "发送中…" : "发送回复"}
                                </Button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* 删评确认弹窗(严格禁止原生 window.confirm) */}
      <Dialog open={deleteTarget !== null} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>删除这条评论？</DialogTitle>
            <DialogDescription>
              {deleteTarget?.replies.length
                ? "平台上的评论和回复将一并删除，无法恢复。"
                : "将从平台上永久删除这条评论，无法恢复。"}
            </DialogDescription>
          </DialogHeader>
          {deleteTarget && (
            <div className="rounded-lg bg-muted/60 px-3 py-2.5 text-sm">
              <div className="truncate text-[13px] font-medium text-foreground">
                {deleteTarget.author || "匿名用户"}
              </div>
              <p className="mt-1 line-clamp-3 text-foreground/90 [overflow-wrap:anywhere]">
                {decodeCommentHtmlEntities(deleteTarget.text)}
              </p>
            </div>
          )}
          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              disabled={moderatingId !== null}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={moderatingId !== null || !deleteTarget}
              onClick={() => deleteTarget && void handleModerate(deleteTarget, "delete")}
            >
              <Trash2 className="size-3.5" />
              {moderatingId ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 屏蔽词管理弹窗 */}
      <BlockWordsDialog
        open={blockDialogOpen}
        onOpenChange={setBlockDialogOpen}
        words={blockWords}
        blockedTotal={blockedTotal}
        canEdit={canWrite}
        onSave={handleSaveBlockWords}
      />

      {/* AI 回复规则弹窗 */}
      <ReplyRulesDialog
        open={rulesDialogOpen}
        onOpenChange={setRulesDialogOpen}
        identity={identity}
        workspaceId={workspaceId}
        connections={supportedConnections}
        canEdit={canSign}
        initialRules={replyRules}
        onSaved={(saved) => setReplyRules(saved)}
        onToast={onToast}
      />
    </div>
  );
}
