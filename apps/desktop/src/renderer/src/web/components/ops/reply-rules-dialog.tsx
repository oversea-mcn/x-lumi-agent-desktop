import {
  BookOpen,
  Check,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Loader2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PlatformIcon } from "@/components/platform-icon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  type AccountReplyRuleOverride,
  type Caller,
  commentsApi,
  type EmojiRuleAction,
  type KnowledgeDocItem,
  knowledgeApi,
  type NegativeRuleAction,
  type PraiseRuleAction,
  type QuestionRuleAction,
  type ReplyQaSource,
  type ReplyRuleActions,
  type SocialConnection,
  type WorkspaceCommentReplyRules,
} from "@/lib/api";

const REPLY_RULES_KB_FILENAME = "comment-reply-rules.md";

type RuleRowOption = {
  value: PraiseRuleAction | EmojiRuleAction | NegativeRuleAction | QuestionRuleAction;
  label: string;
};

const RULE_ACTION_ROWS: {
  key: keyof ReplyRuleActions;
  label: string;
  desc: string;
  options: RuleRowOption[];
}[] = [
  {
    key: "praise",
    label: "好评夸奖",
    desc: "常规致谢回复",
    options: [
      { value: "auto_reply", label: "直接回" },
      { value: "manual", label: "交给我" },
      { value: "ignore", label: "不回" },
    ],
  },
  {
    key: "emoji",
    label: "表情 / 快捷互动",
    desc: "表情或简短回应",
    options: [
      { value: "auto_reply", label: "直接回" },
      { value: "manual", label: "交给我" },
      { value: "ignore", label: "不回" },
    ],
  },
  {
    key: "negative",
    label: "负面 / 刷屏",
    desc: "质疑、辱骂、垃圾广告",
    options: [
      { value: "hide", label: "隐藏" },
      { value: "manual", label: "交给我" },
      { value: "ignore", label: "不处理" },
    ],
  },
  {
    key: "question",
    label: "用户提问",
    desc: "查问答库回复，新问题转人工",
    options: [
      { value: "kb_auto_reply", label: "库内直接回" },
      { value: "manual", label: "交给我" },
    ],
  },
];

const RULE_TEMPLATES: { id: string; label: string; hint: string; body: string }[] = [
  {
    id: "default",
    label: "通用补充口径",
    hint: "语气与禁区",
    body:
      "语气要求：像同行前辈，直给方法，简短自然，不卖焦虑。\n" +
      "不争辩原则：遇到质疑或嫌贵不争辩，优先客观说明。\n" +
      "新问题沉淀：问答库里没有的提问，交由人工回复后补充到问答库。",
  },
  {
    id: "edu",
    label: "课程教育",
    hint: "问课程 / 提示词 / 字幕",
    body:
      "问课程与提示词：按 QA 表说明章节内容与字幕语言（英/繁/西）。\n" +
      "问价格或嫌贵：不争辩，客观说明内容价值与学习方式。\n" +
      "售后打不开链接：交人工先核对订单号，再协助恢复访问。",
  },
  {
    id: "saas",
    label: "SaaS 工具",
    hint: "问工具 / 做法 / 定价",
    body:
      "问工具与工作流做法：优先查产品 QA 文档，给出清晰步骤。\n" +
      "问定价与集成：按 QA 表给标准方案，企业定制需求转人工跟进。\n" +
      "Bug 反馈与报错：礼貌致谢并收集复现环境，转技术支持。",
  },
  {
    id: "factory",
    label: "外贸工厂",
    hint: "问质量 / 起订量 / 报价",
    body:
      "问材质、工艺与起订量 MOQ：按关联报价 QA 表直接说明，引导私信看目录。\n" +
      "涉及阶梯报价、打样周期与认证：交业务人工确认后回填 QA 表。\n" +
      "售后索赔：转人工核对批次号与物流单号。",
  },
];

const DEFAULT_RULES: WorkspaceCommentReplyRules = {
  defaults: {
    actions: {
      praise: "auto_reply",
      emoji: "auto_reply",
      negative: "hide",
      question: "kb_auto_reply",
    },
    body: RULE_TEMPLATES[0]?.body ?? "",
    qaSources: [],
  },
  enabledByConnection: {},
  overridesByConnection: {},
};

function cloneQaSources(list: ReplyQaSource[]): ReplyQaSource[] {
  return list.map((s) => ({ ...s }));
}

function cloneRuleSet(src: AccountReplyRuleOverride): AccountReplyRuleOverride {
  return {
    actions: { ...src.actions },
    body: src.body,
    qaSources: cloneQaSources(src.qaSources),
  };
}

function accountDisplayName(c: SocialConnection): string {
  return (
    c.alias?.trim() ||
    c.displayName?.trim() ||
    c.username?.trim() ||
    `${c.platform.toUpperCase()} 账号`
  );
}

/** 将上传文件名转为符合知识库白名单规则的 ASCII `.md` 文件名。 */
function buildQaMemoryFilename(originalName: string): string {
  const base = originalName.replace(/\.[^.]+$/, "");
  const ascii = base
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 48);
  const stamp = Date.now().toString(36);
  return `qa-${ascii || "doc"}-${stamp}.md`;
}

export interface ReplyRulesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  identity: Caller;
  workspaceId: string;
  connections: SocialConnection[];
  canEdit: boolean;
  initialRules: WorkspaceCommentReplyRules | null;
  onSaved: (rules: WorkspaceCommentReplyRules) => void;
  onToast: (message: string) => void;
}

export function ReplyRulesDialog({
  open,
  onOpenChange,
  identity,
  workspaceId,
  connections,
  canEdit,
  initialRules,
  onSaved,
  onToast,
}: ReplyRulesDialogProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [selectedScope, setSelectedScope] = useState<string>("default");
  const [autoDraft, setAutoDraft] = useState<Record<string, boolean>>({});
  const [actionsDraft, setActionsDraft] = useState<ReplyRuleActions>(
    DEFAULT_RULES.defaults.actions,
  );
  const [bodyDraft, setBodyDraft] = useState<string>(DEFAULT_RULES.defaults.body);
  const [qaDraft, setQaDraft] = useState<ReplyQaSource[]>([]);
  const [overridesDraft, setOverridesDraft] = useState<Record<string, AccountReplyRuleOverride>>(
    {},
  );

  const [kbDocs, setKbDocs] = useState<KnowledgeDocItem[]>([]);
  const [tplOpen, setTplOpen] = useState(false);
  const [kbPickerOpen, setKbPickerOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<ReplyQaSource | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const initialRulesRef = useRef(initialRules);
  initialRulesRef.current = initialRules;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  const hydrateRules = useCallback((r: WorkspaceCommentReplyRules) => {
    setAutoDraft({ ...r.enabledByConnection });
    setActionsDraft({ ...r.defaults.actions });
    setBodyDraft(r.defaults.body);
    setQaDraft(cloneQaSources(r.defaults.qaSources));
    const cloned: Record<string, AccountReplyRuleOverride> = {};
    for (const [k, v] of Object.entries(r.overridesByConnection)) {
      cloned[k] = cloneRuleSet(v);
    }
    setOverridesDraft(cloned);
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSelectedScope("default");
    setTplOpen(false);
    setKbPickerOpen(false);
    setPreviewItem(null);

    const initial = initialRulesRef.current;
    if (initial) {
      hydrateRules(initial);
    } else {
      hydrateRules(DEFAULT_RULES);
    }

    setLoading(!initial);
    Promise.all([
      commentsApi.getRules(identity, workspaceId),
      knowledgeApi.list(identity, workspaceId).catch(() => [] as KnowledgeDocItem[]),
    ])
      .then(([rulesRes, docs]) => {
        if (cancelled) return;
        hydrateRules(rulesRes.rules);
        setKbDocs(docs);
      })
      .catch((err) => {
        if (!cancelled) {
          onToastRef.current(err instanceof Error ? err.message : "读取回复规则失败");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [hydrateRules, identity, open, workspaceId]);

  const kbByFilename = useMemo(() => new Map(kbDocs.map((d) => [d.filename, d])), [kbDocs]);
  const linkableDocs = useMemo(
    () => kbDocs.filter((d) => d.filename !== REPLY_RULES_KB_FILENAME),
    [kbDocs],
  );

  const enabledCount = connections.filter((c) => autoDraft[c.connectionId] === true).length;
  const allOn = connections.length > 0 && enabledCount === connections.length;
  const customCount = connections.filter((c) => Boolean(overridesDraft[c.connectionId])).length;
  const defaultInheritCount = connections.filter(
    (c) => autoDraft[c.connectionId] === true && !overridesDraft[c.connectionId],
  ).length;

  const isDefaultScope = selectedScope === "default";
  const selectedConn = isDefaultScope
    ? null
    : (connections.find((c) => c.connectionId === selectedScope) ?? null);
  const currentOverride = !isDefaultScope ? overridesDraft[selectedScope] : undefined;
  const isCustomAccount = !isDefaultScope && Boolean(currentOverride);
  const isAccountEnabled = !isDefaultScope && autoDraft[selectedScope] === true;
  const isReadOnly = !canEdit || (!isDefaultScope && !isCustomAccount);

  const activeActions = isCustomAccount && currentOverride ? currentOverride.actions : actionsDraft;
  const activeBody = isCustomAccount && currentOverride ? currentOverride.body : bodyDraft;
  const activeQa = isCustomAccount && currentOverride ? currentOverride.qaSources : qaDraft;

  const toggleAllAccounts = () => {
    if (!canEdit) return;
    const next: Record<string, boolean> = { ...autoDraft };
    for (const c of connections) next[c.connectionId] = !allOn;
    setAutoDraft(next);
  };

  const setAccountMode = (connId: string, custom: boolean) => {
    if (!canEdit) return;
    if (custom) {
      setOverridesDraft((prev) => ({
        ...prev,
        [connId]: prev[connId] ?? {
          actions: { ...actionsDraft },
          body: bodyDraft,
          qaSources: cloneQaSources(qaDraft),
        },
      }));
    } else {
      setOverridesDraft((prev) => {
        const next = { ...prev };
        delete next[connId];
        return next;
      });
    }
  };

  const updateCurrentActions = (patch: Partial<ReplyRuleActions>) => {
    if (isReadOnly) return;
    if (isDefaultScope) {
      setActionsDraft((prev) => ({ ...prev, ...patch }));
    } else {
      setOverridesDraft((prev) => {
        const cur = prev[selectedScope];
        if (!cur) return prev;
        return { ...prev, [selectedScope]: { ...cur, actions: { ...cur.actions, ...patch } } };
      });
    }
  };

  const updateCurrentBody = (nextBody: string) => {
    if (isReadOnly) return;
    if (isDefaultScope) {
      setBodyDraft(nextBody);
    } else {
      setOverridesDraft((prev) => {
        const cur = prev[selectedScope];
        if (!cur) return prev;
        return { ...prev, [selectedScope]: { ...cur, body: nextBody } };
      });
    }
  };

  const updateCurrentQa = (updater: (prev: ReplyQaSource[]) => ReplyQaSource[]) => {
    if (isReadOnly) return;
    if (isDefaultScope) {
      setQaDraft(updater);
    } else {
      setOverridesDraft((prev) => {
        const cur = prev[selectedScope];
        if (!cur) return prev;
        return { ...prev, [selectedScope]: { ...cur, qaSources: updater(cur.qaSources) } };
      });
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || isReadOnly || uploading) return;

    setUploading(true);
    try {
      const extracted = await knowledgeApi.extractFile(identity, workspaceId, file);
      if (extracted.status !== "ok" || !extracted.text.trim()) {
        onToast(extracted.error || "没能从文件里读出文字内容，请换一份文档试试");
        return;
      }
      const filename = buildQaMemoryFilename(file.name);
      const mdContent = `# ${file.name}\n\n${extracted.text.trim()}\n`;
      const saved = await knowledgeApi.save(identity, workspaceId, filename, mdContent);
      const isTable = /\.(xlsx|csv)$/i.test(file.name);
      const sizeKb = Math.max(1, Math.round(file.size / 1024));
      const nextItem: ReplyQaSource = {
        id: `qa-up-${Date.now().toString(36)}`,
        name: file.name,
        kind: isTable ? "table" : "file",
        filename: saved.filename,
        meta: `本地上传 · ${sizeKb} KB`,
      };
      updateCurrentQa((prev) => [nextItem, ...prev.filter((x) => x.filename !== saved.filename)]);
      // 同步刷新知识库缓存,保证点「预览」立刻看到真实正文
      const refreshed = await knowledgeApi.list(identity, workspaceId).catch(() => null);
      if (refreshed) {
        setKbDocs(refreshed);
      } else {
        setKbDocs((prev) => [
          {
            filename: saved.filename,
            area: "brand",
            scope: "问答库",
            title: file.name,
            summary: extracted.text.trim().slice(0, 80),
            content: mdContent,
            bytes: saved.bytes,
            origin: "本地上传",
            readonly: false,
          },
          ...prev,
        ]);
      }
      onToast(`已上传「${file.name}」并存入知识库`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "上传文档失败，请稍后重试");
    } finally {
      setUploading(false);
    }
  };

  const toggleLinkKbDoc = (doc: KnowledgeDocItem) => {
    if (isReadOnly) return;
    const exists = activeQa.some((s) => s.filename === doc.filename);
    if (exists) {
      updateCurrentQa((prev) => prev.filter((s) => s.filename !== doc.filename));
    } else {
      updateCurrentQa((prev) => [
        ...prev,
        {
          id: `qa-kb-${doc.filename}`,
          name: doc.title || doc.filename,
          kind: "kb",
          filename: doc.filename,
          meta: `知识库 · ${doc.origin || doc.scope || "已保存"}`,
        },
      ]);
    }
  };

  const handleSave = async () => {
    if (!canEdit || saving) return;
    setSaving(true);
    try {
      const payload: WorkspaceCommentReplyRules = {
        defaults: {
          actions: actionsDraft,
          body: bodyDraft,
          qaSources: qaDraft,
        },
        enabledByConnection: autoDraft,
        overridesByConnection: overridesDraft,
      };
      const res = await commentsApi.updateRules(identity, workspaceId, payload);
      onSaved(res.rules);
      onOpenChange(false);
      onToast("回复规则已保存并同步到知识库");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "保存回复规则失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  };

  const previewContent = previewItem
    ? (kbByFilename.get(previewItem.filename)?.content ??
      "该文档暂未在知识库中找到内容，可能已被删除。")
    : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-[820px]">
        <DialogHeader className="border-b border-border/60 px-5 pt-4 pb-3">
          <DialogTitle className="text-base">回复规则</DialogTitle>
          <DialogDescription className="sr-only">
            按默认规则或单个账号配置评论处理方式、补充规则文档和关联问答库
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex h-[360px] items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在读取回复规则…
          </div>
        ) : (
          <div className="grid max-h-[72vh] grid-cols-1 overflow-hidden sm:grid-cols-[216px_1fr]">
            {/* 左侧：全部默认 + 按账号设置 */}
            <aside className="flex flex-col gap-3 overflow-y-auto border-b border-border/60 bg-sidebar/70 p-2.5 sm:border-r sm:border-b-0">
              <div>
                <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">通用</div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedScope("default");
                    setPreviewItem(null);
                  }}
                  className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                    isDefaultScope
                      ? "border border-border bg-card font-semibold text-foreground shadow-xs"
                      : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">全部默认</span>
                  <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[10px] font-normal text-muted-foreground">
                    {defaultInheritCount} 沿用
                  </span>
                </button>
              </div>

              <div>
                <div className="flex items-center justify-between px-2 pb-1 text-[11px] font-medium text-muted-foreground">
                  <span>
                    按账号设置 ({enabledCount}/{connections.length})
                  </span>
                  {canEdit && connections.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleAllAccounts}
                      className="cursor-pointer font-normal text-muted-foreground hover:text-foreground"
                    >
                      {allOn ? "全部暂停" : "全部开启"}
                    </button>
                  )}
                </div>
                <div className="space-y-0.5">
                  {connections.map((conn) => {
                    const active = selectedScope === conn.connectionId;
                    const enabled = autoDraft[conn.connectionId] === true;
                    const custom = Boolean(overridesDraft[conn.connectionId]);
                    return (
                      <button
                        key={conn.connectionId}
                        type="button"
                        onClick={() => {
                          setSelectedScope(conn.connectionId);
                          setPreviewItem(null);
                        }}
                        className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                          active
                            ? "border border-border bg-card font-semibold text-foreground shadow-xs"
                            : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                        } ${!enabled && !active ? "opacity-55" : ""}`}
                      >
                        <PlatformIcon
                          platform={conn.platform}
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate">{accountDisplayName(conn)}</span>
                        <span
                          className={`shrink-0 rounded-full px-1.5 py-px text-[10px] font-normal ${
                            !enabled
                              ? "border border-dashed border-border text-muted-foreground"
                              : custom
                                ? active
                                  ? "bg-primary text-primary-foreground"
                                  : "bg-foreground/10 font-medium text-foreground"
                                : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {!enabled ? "暂停" : custom ? "自定义" : "默认"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </aside>

            {/* 右侧：规则编辑与问答库预览区 */}
            <div className="space-y-4 overflow-y-auto bg-card px-5 py-4 [scrollbar-gutter:stable]">
              {/* 单账号状态条（仅选中具体账号时显示） */}
              {!isDefaultScope && selectedConn && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/50 px-3.5 py-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <label
                      htmlFor="reply-rule-account-switch"
                      className={`flex items-center gap-2 ${canEdit ? "cursor-pointer" : "cursor-default"}`}
                    >
                      <PlatformIcon
                        platform={selectedConn.platform}
                        className="size-3.5 text-muted-foreground"
                      />
                      <span>{accountDisplayName(selectedConn)} · 自动处理</span>
                    </label>
                    <Switch
                      id="reply-rule-account-switch"
                      checked={isAccountEnabled}
                      disabled={!canEdit}
                      onCheckedChange={(v) =>
                        setAutoDraft((a) => ({ ...a, [selectedConn.connectionId]: v }))
                      }
                    />
                  </div>
                  <div className="grid grid-cols-2 rounded-lg border border-border bg-card p-0.5 text-[11.5px] font-medium">
                    <button
                      type="button"
                      disabled={!canEdit}
                      onClick={() => setAccountMode(selectedConn.connectionId, false)}
                      className={`cursor-pointer rounded-md px-2.5 py-0.5 transition-colors disabled:cursor-default ${
                        !isCustomAccount
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      沿用默认
                    </button>
                    <button
                      type="button"
                      disabled={!canEdit}
                      onClick={() => setAccountMode(selectedConn.connectionId, true)}
                      className={`cursor-pointer rounded-md px-2.5 py-0.5 transition-colors disabled:cursor-default ${
                        isCustomAccount
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      单独设置
                    </button>
                  </div>
                </div>
              )}

              <div className={`space-y-4 ${isReadOnly ? "opacity-65" : ""}`}>
                {/* 1. 处理规则开关 */}
                <section>
                  <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-muted-foreground">处理规则</div>
                    {isDefaultScope && customCount > 0 && canEdit && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setOverridesDraft({})}
                        className="h-6 bg-card px-2 text-xs"
                      >
                        应用到全部账号
                      </Button>
                    )}
                  </div>
                  <div className="divide-y divide-border/60 rounded-xl border border-border bg-card">
                    {RULE_ACTION_ROWS.map((row) => {
                      const current = activeActions[row.key];
                      return (
                        <div
                          key={row.key}
                          className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium text-foreground">
                              {row.label}
                            </div>
                            <div className="text-[11.5px] text-muted-foreground">{row.desc}</div>
                          </div>
                          <div className="grid w-[232px] shrink-0 grid-cols-3 rounded-lg bg-muted p-0.5 text-xs">
                            {row.options.map((opt) => {
                              const active = current === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  disabled={isReadOnly}
                                  onClick={() =>
                                    updateCurrentActions({
                                      [row.key]: opt.value,
                                    } as Partial<ReplyRuleActions>)
                                  }
                                  className={`truncate rounded-md px-2 py-1 text-center text-[11.5px] transition-colors ${
                                    isReadOnly ? "cursor-default" : "cursor-pointer"
                                  } ${
                                    active
                                      ? "bg-card font-medium text-foreground shadow-xs"
                                      : "text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* 2. 补充规则文档 */}
                <section>
                  <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-muted-foreground">
                      补充规则文档（特殊分类与语气）
                    </div>
                    <div
                      aria-hidden={isReadOnly}
                      className={isReadOnly ? "pointer-events-none invisible" : ""}
                    >
                      <Popover open={tplOpen} onOpenChange={setTplOpen}>
                        <PopoverTrigger asChild>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={isReadOnly}
                            className="h-6 px-2 text-xs text-muted-foreground"
                            tabIndex={isReadOnly ? -1 : 0}
                          >
                            套用行业模板 <ChevronDown className="size-3" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-60 p-1.5">
                          {RULE_TEMPLATES.map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => {
                                updateCurrentBody(t.body);
                                setTplOpen(false);
                              }}
                              className="flex w-full cursor-pointer flex-col rounded-md px-2.5 py-1.5 text-left hover:bg-muted"
                            >
                              <span className="text-xs font-medium text-foreground">{t.label}</span>
                              <span className="text-[11px] text-muted-foreground">{t.hint}</span>
                            </button>
                          ))}
                        </PopoverContent>
                      </Popover>
                    </div>
                  </div>
                  <textarea
                    value={activeBody}
                    disabled={isReadOnly}
                    onChange={(e) => updateCurrentBody(e.target.value)}
                    rows={3}
                    maxLength={8000}
                    placeholder="补充你们行业的特殊分类、语气要求或例外情况（如问提示词、问起订量、问集成等）…"
                    className="w-full resize-y rounded-xl border border-border bg-background px-3 py-2 text-[13px] leading-relaxed text-foreground outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-default"
                  />
                </section>

                {/* 3. 关联问答库与话术 */}
                <section>
                  <div className="mb-2 flex min-h-7 flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-muted-foreground">
                      问答库与话术 <span className="font-normal">({activeQa.length} 份已关联)</span>
                    </div>
                    <div
                      aria-hidden={isReadOnly}
                      className={`flex items-center gap-1.5 ${isReadOnly ? "pointer-events-none invisible" : ""}`}
                    >
                      <input
                        ref={fileRef}
                        type="file"
                        accept=".xlsx,.csv,.docx,.pdf,.md,.txt"
                        className="hidden"
                        onChange={(e) => void handleUpload(e)}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs"
                        disabled={isReadOnly || uploading}
                        onClick={() => fileRef.current?.click()}
                        tabIndex={isReadOnly ? -1 : 0}
                      >
                        {uploading ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Upload className="size-3" />
                        )}
                        {uploading ? "解析上传中…" : "上传表格 / 文档"}
                      </Button>
                      <Popover open={kbPickerOpen} onOpenChange={setKbPickerOpen}>
                        <PopoverTrigger asChild>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isReadOnly}
                            className="h-7 px-2.5 text-xs"
                            tabIndex={isReadOnly ? -1 : 0}
                          >
                            <BookOpen className="size-3" /> 关联知识库
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-64 p-1.5">
                          <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                            勾选要关联的知识库文档
                          </div>
                          <div className="max-h-52 overflow-y-auto">
                            {linkableDocs.length === 0 ? (
                              <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                                知识库里还没有可关联的文档，可先上传表格或文档
                              </div>
                            ) : (
                              linkableDocs.map((d) => {
                                const linked = activeQa.some((s) => s.filename === d.filename);
                                return (
                                  <button
                                    key={d.filename}
                                    type="button"
                                    onClick={() => toggleLinkKbDoc(d)}
                                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted"
                                  >
                                    <span
                                      className={`grid size-3.5 shrink-0 place-items-center rounded border ${
                                        linked
                                          ? "border-primary bg-primary text-primary-foreground"
                                          : "border-border"
                                      }`}
                                    >
                                      {linked && <Check className="size-2.5" />}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">
                                      {d.title || d.filename}
                                    </span>
                                    <span className="shrink-0 text-[10px] text-muted-foreground">
                                      {d.origin || d.scope}
                                    </span>
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </PopoverContent>
                      </Popover>
                    </div>
                  </div>

                  {activeQa.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border px-4 py-4 text-center text-xs text-muted-foreground">
                      还没有关联问答库。上传公司的 QA 表格/文档，或关联知识库后，Lumi
                      会据此回复提问。
                    </div>
                  ) : (
                    <div className="divide-y divide-border/60 rounded-xl border border-border bg-card">
                      {activeQa.map((item) => {
                        const isPreviewing = previewItem?.id === item.id;
                        return (
                          <div key={item.id}>
                            <div className="flex items-center gap-2.5 px-3 py-2">
                              <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                                {item.kind === "table" ? (
                                  <FileSpreadsheet className="size-3.5" />
                                ) : (
                                  <FileText className="size-3.5" />
                                )}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[12.5px] font-medium text-foreground">
                                  {item.name}
                                </div>
                                <div className="text-[11px] text-muted-foreground">{item.meta}</div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setPreviewItem(isPreviewing ? null : item)}
                                className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                {isPreviewing ? "收起" : "预览"}
                              </button>
                              <button
                                type="button"
                                disabled={isReadOnly}
                                aria-hidden={isReadOnly}
                                onClick={() => {
                                  if (isPreviewing) setPreviewItem(null);
                                  updateCurrentQa((prev) => prev.filter((x) => x.id !== item.id));
                                }}
                                tabIndex={isReadOnly ? -1 : 0}
                                className={`rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground ${
                                  isReadOnly ? "pointer-events-none invisible" : "cursor-pointer"
                                }`}
                                title="移除关联"
                              >
                                <X className="size-3.5" />
                              </button>
                            </div>
                            {isPreviewing && (
                              <div className="border-t border-border/60 bg-muted/35 px-3.5 py-2.5">
                                <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-foreground/90 [overflow-wrap:anywhere]">
                                  {previewContent}
                                </pre>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-border/60 px-5 py-3">
          <span className="text-[11px] text-muted-foreground">
            {canEdit ? "规则与问答文档同步保存在知识库" : "当前角色为只读，无法修改回复规则"}
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            {canEdit && (
              <Button size="sm" disabled={saving || loading} onClick={() => void handleSave()}>
                {saving ? "保存中…" : "保存"}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
