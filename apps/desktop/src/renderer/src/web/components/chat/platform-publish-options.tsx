import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";

export interface PlatformPublishOptionsProps {
  platform: string;
  options: Record<string, unknown>;
  contentType: "video" | "image" | "document";
  hasCustomCover: boolean;
  disabled: boolean;
  onChange: (key: string, value: unknown) => void;
}

const YOUTUBE_CATEGORIES: Array<{ id: string; label: string }> = [
  { id: "", label: "频道默认" },
  { id: "22", label: "人物与博客" },
  { id: "24", label: "娱乐" },
  { id: "26", label: "教程与风格" },
  { id: "28", label: "科学与技术" },
  { id: "15", label: "宠物与动物" },
  { id: "27", label: "教育" },
  { id: "23", label: "喜剧" },
  { id: "20", label: "游戏" },
  { id: "10", label: "音乐" },
  { id: "17", label: "体育" },
  { id: "19", label: "旅游与活动" },
  { id: "1", label: "电影与动画" },
  { id: "2", label: "汽车" },
  { id: "25", label: "新闻与政治" },
  { id: "29", label: "非营利组织" },
];

const LANGUAGE_OPTIONS: Array<{ code: string; label: string }> = [
  { code: "", label: "不指定" },
  { code: "zh-Hans", label: "简体中文" },
  { code: "zh-Hant", label: "繁体中文" },
  { code: "en", label: "英语" },
  { code: "es", label: "西班牙语" },
  { code: "ja", label: "日语" },
  { code: "ko", label: "韩语" },
  { code: "fr", label: "法语" },
  { code: "de", label: "德语" },
  { code: "pt", label: "葡萄牙语" },
];

const SELECT_CLS =
  "rounded-md bg-card px-2 py-1 text-xs text-foreground ring-1 ring-border outline-none focus:ring-2 focus:ring-ring disabled:opacity-75";

const INPUT_CLS =
  "w-full rounded-md border border-input bg-card px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:ring-2 focus:ring-ring disabled:opacity-75";

function strVal(options: Record<string, unknown>, key: string): string {
  const v = options[key];
  return typeof v === "string" ? v : "";
}

function Field({
  label,
  className = "",
  children,
}: {
  label: string;
  className?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={`space-y-1 ${className}`}>
      <label htmlFor={id} className="block text-[11px] text-muted-foreground">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

function AdvancedToggle({
  expanded,
  onToggle,
  filledCount,
}: {
  expanded: boolean;
  onToggle: () => void;
  filledCount: number;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
    >
      {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
      <span>更多设置</span>
      {filledCount > 0 && (
        <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
          已设 {filledCount} 项
        </span>
      )}
    </button>
  );
}

function parseCollaborators(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map((s) => s.trim().replace(/^@+/, ""))
    .filter(Boolean);
}

function countMoreFilled(
  platform: string,
  options: Record<string, unknown>,
  contentType: "video" | "image" | "document",
): number {
  const isVideo = contentType === "video";
  const isImage = contentType === "image";
  const isDoc = contentType === "document";
  if (platform === "tiktok") {
    return [
      Boolean(options.brandOrganicToggle),
      Boolean(options.brandContentToggle),
      isVideo && typeof options.videoCoverTimestampMs === "number",
    ].filter(Boolean).length;
  }
  if (platform === "youtube") {
    return [
      Boolean(strVal(options, "license") && strVal(options, "license") !== "youtube"),
      options.embeddable === false,
      options.publicStatsViewable === false,
      Boolean(strVal(options, "defaultLanguage")),
      Boolean(strVal(options, "defaultAudioLanguage")),
      Boolean(strVal(options, "playlistId")),
      Boolean(strVal(options, "firstComment")),
    ].filter(Boolean).length;
  }
  if (platform === "instagram") {
    return [
      Boolean(strVal(options, "locationId")),
      isImage && Boolean(strVal(options, "altText")),
    ].filter(Boolean).length;
  }
  if (platform === "threads") {
    return isImage && strVal(options, "altText") ? 1 : 0;
  }
  if (platform === "x") {
    return [
      Boolean(strVal(options, "quoteTweetId")),
      Boolean(strVal(options, "geoPlaceId")),
    ].filter(Boolean).length;
  }
  if (platform === "pinterest") {
    return [Boolean(strVal(options, "boardSectionId")), Boolean(strVal(options, "note"))].filter(
      Boolean,
    ).length;
  }
  if (platform === "linkedin") {
    return [
      isVideo && Boolean(strVal(options, "videoTitle")),
      isDoc && Boolean(strVal(options, "documentTitle")),
      isImage && Boolean(strVal(options, "altText")),
    ].filter(Boolean).length;
  }
  return 0;
}

export function PlatformPublishOptions({
  platform,
  options,
  contentType,
  hasCustomCover,
  disabled,
  onChange,
}: PlatformPublishOptionsProps) {
  const p = platform.trim().toLowerCase();
  const isVideo = contentType === "video";
  const isImage = contentType === "image";
  const isDoc = contentType === "document";
  const checkCursor = disabled ? "cursor-default" : "cursor-pointer";

  const moreFilled = countMoreFilled(p, options, contentType);
  // 仅在初始有已填项时默认展开;用户清空输入时不自动折叠,避免打断编辑
  const [moreOpen, setMoreOpen] = useState(() => moreFilled > 0);
  const toggleMore = () => setMoreOpen((prev) => !prev);

  const externalCollabsKey = Array.isArray(options.collaborators)
    ? options.collaborators.filter((x): x is string => typeof x === "string").join(",")
    : "";
  const [collabInput, setCollabInput] = useState(() =>
    externalCollabsKey ? externalCollabsKey.split(",").join(", ") : "",
  );

  useEffect(() => {
    setCollabInput((prev) => {
      const parsedPrev = parseCollaborators(prev).join(",");
      return parsedPrev === externalCollabsKey
        ? prev
        : externalCollabsKey
          ? externalCollabsKey.split(",").join(", ")
          : "";
    });
  }, [externalCollabsKey]);

  if (p === "tiktok") {
    const coverSec =
      typeof options.videoCoverTimestampMs === "number"
        ? String(options.videoCoverTimestampMs / 1000)
        : "";

    return (
      <div className="space-y-2 rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">谁可以看</span>
            <select
              disabled={disabled}
              value={strVal(options, "privacyLevel") || "PUBLIC_TO_EVERYONE"}
              onChange={(e) => onChange("privacyLevel", e.target.value)}
              className={SELECT_CLS}
            >
              <option value="PUBLIC_TO_EVERYONE">所有人</option>
              <option value="MUTUAL_FOLLOW_FRIENDS">互关好友</option>
              <option value="FOLLOWER_OF_CREATOR">粉丝可见</option>
              <option value="SELF_ONLY">仅自己</option>
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <label
              className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
            >
              <input
                type="checkbox"
                disabled={disabled}
                checked={options.allowComments !== false}
                onChange={(e) => onChange("allowComments", e.target.checked)}
                className="accent-harbor"
              />
              允许评论
            </label>
            {isVideo && (
              <>
                <label
                  className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={options.allowDuet !== false}
                    onChange={(e) => onChange("allowDuet", e.target.checked)}
                    className="accent-harbor"
                  />
                  允许合拍
                </label>
                <label
                  className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={options.allowStitch !== false}
                    onChange={(e) => onChange("allowStitch", e.target.checked)}
                    className="accent-harbor"
                  />
                  允许拼接
                </label>
              </>
            )}
            <label
              className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
            >
              <input
                type="checkbox"
                disabled={disabled}
                checked={Boolean(options.isAigc)}
                onChange={(e) => onChange("isAigc", e.target.checked)}
                className="accent-harbor"
              />
              AI 生成声明
            </label>
          </div>
        </div>

        <div className="border-t border-border/50 pt-1.5">
          <AdvancedToggle expanded={moreOpen} onToggle={toggleMore} filledCount={moreFilled} />
          {moreOpen && (
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                <span className="text-muted-foreground">商业内容披露</span>
                <label
                  className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={Boolean(options.brandOrganicToggle)}
                    onChange={(e) => onChange("brandOrganicToggle", e.target.checked || undefined)}
                    className="accent-harbor"
                  />
                  推广自有品牌
                </label>
                <label
                  className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={Boolean(options.brandContentToggle)}
                    onChange={(e) => onChange("brandContentToggle", e.target.checked || undefined)}
                    className="accent-harbor"
                  />
                  付费合作推广
                </label>
              </div>
              {isVideo && (
                <Field
                  label={`默认封面截帧时间（秒）${hasCustomCover ? " · 已选自定义封面，此项不会生效" : ""}`}
                  className="sm:col-span-2"
                >
                  {(id) => (
                    <input
                      id={id}
                      type="number"
                      min={0}
                      step={0.5}
                      disabled={disabled || hasCustomCover}
                      value={coverSec}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (!raw) {
                          onChange("videoCoverTimestampMs", undefined);
                          return;
                        }
                        const num = Number(raw);
                        if (Number.isFinite(num) && num >= 0) {
                          onChange("videoCoverTimestampMs", Math.round(num * 1000));
                        }
                      }}
                      placeholder="默认 1 秒"
                      className={`${INPUT_CLS} max-w-[160px]`}
                    />
                  )}
                </Field>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (p === "youtube") {
    return (
      <div className="space-y-2 rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5">
              <span className="text-muted-foreground">可见性</span>
              <select
                disabled={disabled}
                value={strVal(options, "visibility") || "public"}
                onChange={(e) => onChange("visibility", e.target.value)}
                className={SELECT_CLS}
              >
                <option value="public">公开</option>
                <option value="unlisted">不公开列表</option>
                <option value="private">私享</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-muted-foreground">分类</span>
              <select
                disabled={disabled}
                value={strVal(options, "categoryId")}
                onChange={(e) => onChange("categoryId", e.target.value || undefined)}
                className={SELECT_CLS}
              >
                {YOUTUBE_CATEGORIES.map((c) => (
                  <option key={c.id || "default"} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label
            className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
          >
            <input
              type="checkbox"
              disabled={disabled}
              checked={Boolean(options.madeForKids)}
              onChange={(e) => onChange("madeForKids", e.target.checked)}
              className="accent-harbor"
            />
            面向儿童
          </label>
        </div>

        <div className="border-t border-border/50 pt-1.5">
          <AdvancedToggle expanded={moreOpen} onToggle={toggleMore} filledCount={moreFilled} />
          {moreOpen && (
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="许可协议">
                {(id) => (
                  <select
                    id={id}
                    disabled={disabled}
                    value={strVal(options, "license") || "youtube"}
                    onChange={(e) =>
                      onChange("license", e.target.value === "youtube" ? undefined : e.target.value)
                    }
                    className={`${SELECT_CLS} w-full`}
                  >
                    <option value="youtube">标准 YouTube 许可</option>
                    <option value="creativeCommon">知识共享（署名）</option>
                  </select>
                )}
              </Field>
              <Field label="加入播放列表">
                {(id) => (
                  <input
                    id={id}
                    type="text"
                    disabled={disabled}
                    value={strVal(options, "playlistId")}
                    onChange={(e) => onChange("playlistId", e.target.value.trim() || undefined)}
                    placeholder="可选，填播放列表编号"
                    className={INPUT_CLS}
                  />
                )}
              </Field>
              <Field label="标题与简介语言">
                {(id) => (
                  <select
                    id={id}
                    disabled={disabled}
                    value={strVal(options, "defaultLanguage")}
                    onChange={(e) => onChange("defaultLanguage", e.target.value || undefined)}
                    className={`${SELECT_CLS} w-full`}
                  >
                    {LANGUAGE_OPTIONS.map((l) => (
                      <option key={l.code || "none"} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="视频配音语言">
                {(id) => (
                  <select
                    id={id}
                    disabled={disabled}
                    value={strVal(options, "defaultAudioLanguage")}
                    onChange={(e) => onChange("defaultAudioLanguage", e.target.value || undefined)}
                    className={`${SELECT_CLS} w-full`}
                  >
                    {LANGUAGE_OPTIONS.map((l) => (
                      <option key={l.code || "none"} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
                <label
                  className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={options.embeddable !== false}
                    onChange={(e) => onChange("embeddable", e.target.checked ? undefined : false)}
                    className="accent-harbor"
                  />
                  允许外部嵌入
                </label>
                <label
                  className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={options.publicStatsViewable !== false}
                    onChange={(e) =>
                      onChange("publicStatsViewable", e.target.checked ? undefined : false)
                    }
                    className="accent-harbor"
                  />
                  公开观看与点赞数
                </label>
              </div>
              <Field label="发布后自动发首条评论" className="sm:col-span-2">
                {(id) => (
                  <input
                    id={id}
                    type="text"
                    disabled={disabled}
                    value={strVal(options, "firstComment")}
                    onChange={(e) => onChange("firstComment", e.target.value || undefined)}
                    placeholder="可选，发布成功后自动在评论区补充引导语或链接"
                    className={INPUT_CLS}
                  />
                )}
              </Field>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (p === "instagram") {
    return (
      <div className="space-y-2 rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {isVideo && (
            <label
              className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
            >
              <input
                type="checkbox"
                disabled={disabled}
                checked={options.shareToFeed !== false}
                onChange={(e) => onChange("shareToFeed", e.target.checked)}
                className="accent-harbor"
              />
              Reels 同步显示到主页动态
            </label>
          )}
          <label className="flex min-w-[200px] flex-1 items-center gap-2">
            <span className="shrink-0 text-muted-foreground">协作者</span>
            <input
              type="text"
              disabled={disabled}
              value={collabInput}
              onChange={(e) => {
                const raw = e.target.value;
                setCollabInput(raw);
                const list = parseCollaborators(raw);
                onChange("collaborators", list.length > 0 ? list : undefined);
              }}
              placeholder="用户名，逗号分隔（不含 @）"
              className={INPUT_CLS}
            />
          </label>
        </div>

        <div className="border-t border-border/50 pt-1.5">
          <AdvancedToggle expanded={moreOpen} onToggle={toggleMore} filledCount={moreFilled} />
          {moreOpen && (
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="地点编号">
                {(id) => (
                  <input
                    id={id}
                    type="text"
                    disabled={disabled}
                    value={strVal(options, "locationId")}
                    onChange={(e) => onChange("locationId", e.target.value.trim() || undefined)}
                    placeholder="可选，关联地点主页编号"
                    className={INPUT_CLS}
                  />
                )}
              </Field>
              {isImage && (
                <Field label="图片替代文本">
                  {(id) => (
                    <input
                      id={id}
                      type="text"
                      disabled={disabled}
                      value={strVal(options, "altText")}
                      onChange={(e) => onChange("altText", e.target.value || undefined)}
                      placeholder="描述图片画面，便于无障碍阅读"
                      className={INPUT_CLS}
                    />
                  )}
                </Field>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (p === "facebook") {
    return (
      <div className="rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <Field label="发布后自动发首条评论（常用于补充外链或互动引导）">
          {(id) => (
            <input
              id={id}
              type="text"
              disabled={disabled}
              value={strVal(options, "firstComment")}
              onChange={(e) => onChange("firstComment", e.target.value || undefined)}
              placeholder="可选，留空则不自动评论"
              className={INPUT_CLS}
            />
          )}
        </Field>
      </div>
    );
  }

  if (p === "threads") {
    return (
      <div className="space-y-2 rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">谁可以回复</span>
            <select
              disabled={disabled}
              value={strVal(options, "replyControl") || "everyone"}
              onChange={(e) =>
                onChange("replyControl", e.target.value === "everyone" ? undefined : e.target.value)
              }
              className={SELECT_CLS}
            >
              <option value="everyone">所有人</option>
              <option value="accounts_you_follow">我关注的人</option>
              <option value="mentioned_only">仅提及的人</option>
            </select>
          </label>
          <label className="flex min-w-[180px] flex-1 items-center gap-2">
            <span className="shrink-0 text-muted-foreground">主话题</span>
            <input
              type="text"
              disabled={disabled}
              value={strVal(options, "topicTag")}
              onChange={(e) => onChange("topicTag", e.target.value.replace(/^#+/, "") || undefined)}
              placeholder="可选，单个话题词（不含 #）"
              className={INPUT_CLS}
            />
          </label>
        </div>

        {isImage && (
          <div className="border-t border-border/50 pt-1.5">
            <AdvancedToggle expanded={moreOpen} onToggle={toggleMore} filledCount={moreFilled} />
            {moreOpen && (
              <div className="mt-2">
                <Field label="图片替代文本">
                  {(id) => (
                    <input
                      id={id}
                      type="text"
                      disabled={disabled}
                      value={strVal(options, "altText")}
                      onChange={(e) => onChange("altText", e.target.value || undefined)}
                      placeholder="描述图片画面，便于无障碍阅读"
                      className={INPUT_CLS}
                    />
                  )}
                </Field>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (p === "x") {
    return (
      <div className="space-y-2 rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">谁可以回复</span>
            <select
              disabled={disabled}
              value={strVal(options, "replySettings")}
              onChange={(e) => onChange("replySettings", e.target.value || undefined)}
              className={SELECT_CLS}
            >
              <option value="">所有人</option>
              <option value="following">我关注的人</option>
              <option value="mentionedUsers">仅提及的人</option>
              <option value="subscribers">仅订阅者</option>
            </select>
          </label>
          <label
            className={`inline-flex items-center gap-1.5 text-muted-foreground ${checkCursor}`}
          >
            <input
              type="checkbox"
              disabled={disabled}
              checked={Boolean(options.forSuperFollowersOnly)}
              onChange={(e) => onChange("forSuperFollowersOnly", e.target.checked || undefined)}
              className="accent-harbor"
            />
            仅订阅者可见
          </label>
        </div>

        <div className="border-t border-border/50 pt-1.5">
          <AdvancedToggle expanded={moreOpen} onToggle={toggleMore} filledCount={moreFilled} />
          {moreOpen && (
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="引用帖子编号">
                {(id) => (
                  <input
                    id={id}
                    type="text"
                    disabled={disabled}
                    value={strVal(options, "quoteTweetId")}
                    onChange={(e) => onChange("quoteTweetId", e.target.value.trim() || undefined)}
                    placeholder="可选，填写要引用的原帖编号"
                    className={INPUT_CLS}
                  />
                )}
              </Field>
              <Field label="地点编号">
                {(id) => (
                  <input
                    id={id}
                    type="text"
                    disabled={disabled}
                    value={strVal(options, "geoPlaceId")}
                    onChange={(e) => onChange("geoPlaceId", e.target.value.trim() || undefined)}
                    placeholder="可选，关联地点编号"
                    className={INPUT_CLS}
                  />
                )}
              </Field>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (p === "pinterest") {
    const linkVal = strVal(options, "link");
    const linkInvalid = Boolean(linkVal && !/^https?:\/\//i.test(linkVal));

    return (
      <div className="space-y-2 rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Field label="跳转链接">
            {(id) => (
              <div className="space-y-1">
                <input
                  id={id}
                  type="url"
                  disabled={disabled}
                  value={linkVal}
                  onChange={(e) => onChange("link", e.target.value.trim() || undefined)}
                  placeholder="https://..."
                  className={INPUT_CLS}
                />
                {linkInvalid && (
                  <p className="text-[11px] text-[var(--status-warn-fg)]">
                    需以 http:// 或 https:// 开头，否则保存后不会生效
                  </p>
                )}
              </div>
            )}
          </Field>
          <Field label="替代文本">
            {(id) => (
              <input
                id={id}
                type="text"
                disabled={disabled}
                value={strVal(options, "altText")}
                onChange={(e) => onChange("altText", e.target.value || undefined)}
                placeholder="描述画面内容，提升搜索收录"
                className={INPUT_CLS}
              />
            )}
          </Field>
        </div>

        <div className="border-t border-border/50 pt-1.5">
          <AdvancedToggle expanded={moreOpen} onToggle={toggleMore} filledCount={moreFilled} />
          {moreOpen && (
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="画板分区编号">
                {(id) => (
                  <input
                    id={id}
                    type="text"
                    disabled={disabled}
                    value={strVal(options, "boardSectionId")}
                    onChange={(e) => onChange("boardSectionId", e.target.value.trim() || undefined)}
                    placeholder="可选，放入指定分区"
                    className={INPUT_CLS}
                  />
                )}
              </Field>
              <Field label="私有备注">
                {(id) => (
                  <input
                    id={id}
                    type="text"
                    disabled={disabled}
                    value={strVal(options, "note")}
                    onChange={(e) => onChange("note", e.target.value || undefined)}
                    placeholder="仅自己可见"
                    className={INPUT_CLS}
                  />
                )}
              </Field>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (p === "linkedin") {
    return (
      <div className="space-y-2 rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">可见范围</span>
            <select
              disabled={disabled}
              value={strVal(options, "visibility") || "PUBLIC"}
              onChange={(e) =>
                onChange("visibility", e.target.value === "PUBLIC" ? undefined : e.target.value)
              }
              className={SELECT_CLS}
            >
              <option value="PUBLIC">所有人</option>
              <option value="LOGGED_IN">仅登录用户</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">动态流分发</span>
            <select
              disabled={disabled}
              value={strVal(options, "feedDistribution") || "MAIN_FEED"}
              onChange={(e) =>
                onChange(
                  "feedDistribution",
                  e.target.value === "MAIN_FEED" ? undefined : e.target.value,
                )
              }
              className={SELECT_CLS}
            >
              <option value="MAIN_FEED">推送到主动态流</option>
              <option value="NONE">不推送到动态流</option>
            </select>
          </label>
        </div>

        {(isVideo || isDoc || isImage) && (
          <div className="border-t border-border/50 pt-1.5">
            <AdvancedToggle expanded={moreOpen} onToggle={toggleMore} filledCount={moreFilled} />
            {moreOpen && (
              <div className="mt-2">
                {isVideo && (
                  <Field label="视频标题">
                    {(id) => (
                      <input
                        id={id}
                        type="text"
                        disabled={disabled}
                        value={strVal(options, "videoTitle")}
                        onChange={(e) => onChange("videoTitle", e.target.value || undefined)}
                        placeholder="可选，显示在视频播放器上的标题"
                        className={INPUT_CLS}
                      />
                    )}
                  </Field>
                )}
                {isDoc && (
                  <Field label="文档标题">
                    {(id) => (
                      <input
                        id={id}
                        type="text"
                        disabled={disabled}
                        value={strVal(options, "documentTitle")}
                        onChange={(e) => onChange("documentTitle", e.target.value || undefined)}
                        placeholder="PDF 轮播卡片上显示的标题"
                        className={INPUT_CLS}
                      />
                    )}
                  </Field>
                )}
                {isImage && (
                  <Field label="图片替代文本">
                    {(id) => (
                      <input
                        id={id}
                        type="text"
                        disabled={disabled}
                        value={strVal(options, "altText")}
                        onChange={(e) => onChange("altText", e.target.value || undefined)}
                        placeholder="描述图片画面，便于无障碍阅读"
                        className={INPUT_CLS}
                      />
                    )}
                  </Field>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return null;
}
