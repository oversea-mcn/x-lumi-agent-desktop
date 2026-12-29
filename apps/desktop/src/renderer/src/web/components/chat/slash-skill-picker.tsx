import { Loader2, Search, Slash, Sparkles } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type BuiltinSkillInfo, type Caller, skillsApi, type WorkspaceSkillInfo } from "@/lib/api";
import { applySlashSkillToken, detectSlashSkill, type SlashSkillMatch } from "@/lib/slash-skill";

interface SkillOption {
  slug: string;
  title: string;
  description: string;
  source: "custom" | "builtin";
}

const SKILLS_CACHE_TTL_MS = 30_000;

interface CacheEntry {
  data: SkillOption[];
  fetchedAt: number;
}

const skillsCache = new Map<string, CacheEntry>();
const skillsInflight = new Map<string, Promise<SkillOption[]>>();
let cacheEpoch = 0;

/**
 * 在 Cookie 登录态(identity=null)下按 workspaceId(全平台唯一且归属单租户)隔离缓存桶,
 * 在 DevHeader 模式下按 tenantId 隔离;绝不使用跨租户共享的全局 "session" key。
 */
function skillCacheKey(identity: Caller, workspaceId: string): string {
  if (identity?.tenantId) return `ten:${identity.tenantId}`;
  return workspaceId ? `ws:${workspaceId}` : "";
}

export function clearSlashSkillsCache(): void {
  cacheEpoch += 1;
  skillsCache.clear();
  skillsInflight.clear();
}

function normalizeSkillOptions(res: {
  custom: WorkspaceSkillInfo[];
  builtin: BuiltinSkillInfo[];
}): SkillOption[] {
  const custom: SkillOption[] = res.custom
    .filter((s) => s.enabled)
    .map((s) => ({
      slug: s.slug,
      title: s.title,
      description: s.description,
      source: "custom",
    }));
  const builtin: SkillOption[] = res.builtin.map((s) => ({
    slug: s.slug,
    title: s.title,
    description: s.description,
    source: "builtin",
  }));
  return [...custom, ...builtin];
}

function loadSkillOptions(identity: Caller, workspaceId: string): Promise<SkillOption[]> {
  const key = skillCacheKey(identity, workspaceId);
  if (!key) {
    return skillsApi.list(identity).then(normalizeSkillOptions);
  }
  const cached = skillsCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < SKILLS_CACHE_TTL_MS) {
    return Promise.resolve(cached.data);
  }
  const existing = skillsInflight.get(key);
  if (existing) return existing;
  const epoch = cacheEpoch;
  const req = skillsApi
    .list(identity)
    .then((res) => {
      const data = normalizeSkillOptions(res);
      if (epoch === cacheEpoch) {
        skillsCache.set(key, { data, fetchedAt: Date.now() });
      }
      return data;
    })
    .finally(() => {
      if (skillsInflight.get(key) === req) {
        skillsInflight.delete(key);
      }
    });
  skillsInflight.set(key, req);
  return req;
}

/**
 * 统一管理输入框键入 `/` 触发 SlashSkillPicker 的状态:
 * - 在输入框开头键入 `/` 或 `/query` 自动弹出且保持输入框焦点继续筛选;
 * - 选中技能后把触发片段替换为 `/<slug> ` 并收起面板;
 * - 按 Esc 或删掉 `/` / 输入空格自动收起。
 */
export function useSlashSkill(setText: (updater: (prev: string) => string) => void) {
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<SlashSkillMatch | null>(null);

  const handleTextChange = (nextValue: string, cursor: number | null): boolean => {
    const match = detectSlashSkill(nextValue, cursor ?? nextValue.length);
    if (match) {
      setTrigger(match);
      setOpen(true);
      return true;
    }
    if (trigger) {
      setTrigger(null);
      setOpen(false);
    }
    return false;
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setTrigger(null);
  };

  const selectSkill = (slug: string) => {
    const current = trigger;
    setText((prev) => applySlashSkillToken(prev, current, slug));
    setTrigger(null);
    setOpen(false);
  };

  const close = () => {
    setOpen(false);
    setTrigger(null);
  };

  return {
    open,
    trigger,
    externalQuery: trigger ? trigger.query : undefined,
    preserveFocus: trigger !== null,
    handleTextChange,
    handleOpenChange,
    selectSkill,
    close,
  };
}

export interface SlashSkillPickerHandle {
  /** 在 textarea onKeyDown 中优先调用:返回 true 表示按键已被技能面板消费。 */
  handleKeyDown: (e: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean;
}

export interface SlashSkillPickerProps {
  ref?: Ref<SlashSkillPickerHandle>;
  identity: Caller;
  workspaceId: string | null;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  externalQuery?: string;
  preserveFocus?: boolean;
  onSelectSkill: (slug: string) => void;
  onError?: (message: string) => void;
}

export function SlashSkillPicker({
  ref,
  identity,
  workspaceId,
  disabled,
  open: controlledOpen,
  onOpenChange,
  externalQuery,
  preserveFocus,
  onSelectSkill,
  onError,
}: SlashSkillPickerProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next);
      onOpenChangeRef.current?.(next);
    },
    [controlledOpen],
  );

  const [query, setQuery] = useState("");
  const [skills, setSkills] = useState<SkillOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [selection, setSelection] = useState<{ key: string; index: number }>({ key: "", index: 0 });
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const scopeKey = workspaceId ? skillCacheKey(identity, workspaceId) : "";
  const prevScopeRef = useRef(scopeKey);

  // 切换工作区或租户身份时立即重置状态并关闭面板，绝不跨租户展示旧自定义技能
  useEffect(() => {
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    const cached = scopeKey ? skillsCache.get(scopeKey) : undefined;
    setSkills(cached ? cached.data : []);
    setQuery("");
    setLoading(false);
    setSelection({ key: "", index: 0 });
    setOpen(false);
  }, [scopeKey, setOpen]);

  useEffect(() => {
    if (!open || !workspaceId) return;
    let cancelled = false;
    setLoading(true);
    loadSkillOptions(identity, workspaceId)
      .then((list) => {
        if (!cancelled) setSkills(list);
      })
      .catch((err) => {
        if (!cancelled) {
          const key = skillCacheKey(identity, workspaceId);
          const cached = key ? skillsCache.get(key) : undefined;
          if (!cached) setSkills([]);
          onErrorRef.current?.(err instanceof Error ? err.message : "技能列表加载失败");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, identity, workspaceId]);

  const effectiveQuery = (externalQuery !== undefined ? externalQuery : query).trim().toLowerCase();

  const filtered = useMemo(() => {
    if (!effectiveQuery) return skills;
    return skills.filter((s) =>
      `${s.slug} ${s.title} ${s.description}`.toLowerCase().includes(effectiveQuery),
    );
  }, [skills, effectiveQuery]);

  const selectionKey = `${scopeKey}|${open ? "1" : "0"}|${effectiveQuery}`;
  const rawIndex = selection.key === selectionKey ? selection.index : 0;
  const boundedIndex = filtered.length > 0 ? Math.min(rawIndex, filtered.length - 1) : 0;

  useImperativeHandle(
    ref,
    () => ({
      handleKeyDown(e) {
        if (!open) return false;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (filtered.length > 0) {
            setSelection({ key: selectionKey, index: (boundedIndex + 1) % filtered.length });
          }
          return true;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          if (filtered.length > 0) {
            setSelection({
              key: selectionKey,
              index: (boundedIndex - 1 + filtered.length) % filtered.length,
            });
          }
          return true;
        }
        if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
          e.preventDefault();
          const chosen = filtered[boundedIndex];
          if (chosen) {
            onSelectSkill(chosen.slug);
            setQuery("");
          }
          return true;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setOpen(false);
          setQuery("");
          return true;
        }
        return false;
      },
    }),
    [open, filtered, boundedIndex, selectionKey, onSelectSkill, setOpen],
  );

  const triggerDisabled = Boolean(disabled || !workspaceId);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={triggerDisabled}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
        >
          <Slash className="size-3.5" />
          <span>技能</span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        onOpenAutoFocus={(e) => {
          if (preserveFocus) e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
        }}
        className="w-80 overflow-hidden rounded-2xl border border-border bg-popover p-0 shadow-lg"
      >
        <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            type="text"
            value={externalQuery !== undefined ? externalQuery : query}
            readOnly={externalQuery !== undefined}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索技能名称或 /命令…"
            className="w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
          />
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5">
          {loading && skills.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在加载技能…</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {effectiveQuery ? "没有匹配的技能" : "还没有可用技能"}
            </div>
          ) : (
            <div className="space-y-0.5">
              {filtered.map((skill, idx) => {
                const active = idx === boundedIndex;
                return (
                  <button
                    key={`${skill.source}:${skill.slug}`}
                    type="button"
                    onMouseEnter={() => setSelection({ key: selectionKey, index: idx })}
                    onClick={() => {
                      onSelectSkill(skill.slug);
                      setQuery("");
                    }}
                    className={`flex w-full cursor-pointer items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
                      active ? "bg-muted/80" : "hover:bg-muted/60"
                    }`}
                  >
                    <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-lg bg-secondary text-harbor">
                      <Sparkles className="size-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-foreground">
                          {skill.title}
                        </span>
                        <span
                          className={
                            skill.source === "custom"
                              ? "shrink-0 rounded bg-harbor/12 px-1.5 py-0.5 text-[10px] font-medium text-harbor"
                              : "shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                          }
                        >
                          {skill.source === "custom" ? "自定义" : "内置"}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        <code className="shrink-0 font-mono text-[10px] text-foreground/75">
                          /{skill.slug}
                        </code>
                        <span className="truncate">{skill.description}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
