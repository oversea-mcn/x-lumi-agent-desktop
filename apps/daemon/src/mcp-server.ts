import type { DatabaseSync } from "node:sqlite";
import {
  createApproval,
  createLocalTask,
  getApproval,
  getWorkspace,
  listLocalTasks,
  listPendingApprovalsByRun,
  searchKnowledgeDocs,
  transitionApproval,
} from "@lumi-desktop/db";
import { type ApprovalKind, makeId } from "@lumi-desktop/shared";
import {
  getPlatformSpec,
  listBuiltinSkills,
  listPlatformSpecs,
  loadBuiltinSkill,
  reviewContent,
} from "@lumi-desktop/tools-lumi";
import { probeMediaFile, scanLocalMediaDir } from "@lumi-desktop/tools-media";
import {
  computeNextRunTimestamps,
  formatLocalScheduleLabel,
  parseNaturalScheduleText,
} from "./local-schedule.ts";
import type { LumiCloudAccountStore } from "./lumi-cloud.ts";
import { normalizeProposePublishInput } from "./publish-approval-normalizer.ts";
import { deriveIntervalMinutes } from "./task-scheduler.ts";

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const LUMI_MCP_TOOLS: McpToolDef[] = [
  {
    name: "list_connections",
    description:
      "列出当前品牌空间已绑定的海外社媒账号（含 connectionId、平台、账号名、状态）。查评论、发帖或查数据前可先调用获取 connectionId。",
    inputSchema: {
      type: "object",
      properties: {
        platform: {
          type: "string",
          description:
            "可选，按平台筛选（如 facebook / tiktok / youtube / instagram / x / threads）",
        },
      },
    },
  },
  {
    name: "fetch_comments",
    description:
      "拉取当前品牌空间或指定社媒账号/帖子的真实粉丝评论（通过 Lumi 云端评论工作台实时查询）。绝不编造评论。",
    inputSchema: {
      type: "object",
      properties: {
        connectionId: { type: "string", description: "可选，限定某个社媒账号的 connectionId" },
        platform: {
          type: "string",
          description: "可选，按平台筛选（如 facebook / youtube / tiktok / instagram）",
        },
        postId: { type: "string", description: "可选，限定某条帖子的 ID" },
        tab: {
          type: "string",
          enum: ["all", "pending", "replied", "hidden"],
          description: "可选，筛选状态（默认 all）",
        },
        q: { type: "string", description: "可选，搜索评论关键词" },
        limit: { type: "number", description: "返回条数上限（默认 30，最大 80）" },
        pullFresh: {
          type: "boolean",
          description: "若传了 connectionId 和 postId，是否先从上游实时拉取最新评论（默认 false）",
        },
      },
    },
  },
  {
    name: "list_posts",
    description:
      "列出某个已绑定社媒账号最近发布的帖子/视频列表（用于查帖子 ID 后进一步拉取单帖评论）。",
    inputSchema: {
      type: "object",
      properties: {
        connectionId: {
          type: "string",
          description: "社媒账号的 connectionId（可先调 list_connections 获取）",
        },
        limit: { type: "number", description: "返回条数（默认 20）" },
      },
      required: ["connectionId"],
    },
  },
  {
    name: "get_analytics",
    description: "查询当前品牌空间最近一段时间的真实社媒播放/互动/涨粉与广告投放数据汇总。",
    inputSchema: {
      type: "object",
      properties: {
        start: { type: "string", description: "开始日期 YYYY-MM-DD（默认近 7 天）" },
        end: { type: "string", description: "结束日期 YYYY-MM-DD（默认今天）" },
        connectionId: { type: "string", description: "可选，限定单个社媒账号" },
      },
    },
  },
  {
    name: "search_knowledge",
    description:
      "检索当前品牌空间的云端品牌知识库与本地知识文档（品牌调性、产品卖点、常见问答、禁忌词等）。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词，留空返回全部文档摘要" },
      },
    },
  },
  {
    name: "platform_capability",
    description: "查询各海外社媒平台的标题/正文字数上限、话题标签规范与视频/图文能力矩阵。",
    inputSchema: {
      type: "object",
      properties: {
        platform: {
          type: "string",
          description:
            "平台名（tiktok / youtube / instagram / facebook / x / threads / pinterest / linkedin / reddit），留空返回全部",
        },
      },
    },
  },
  {
    name: "review_content",
    description: "发布前确定性合规与字数体检，检查敏感词、违禁标签与字数上限。",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", description: "目标平台" },
        title: { type: "string", description: "可选标题" },
        body: { type: "string", description: "正文文案" },
        hashtags: { type: "array", items: { type: "string" }, description: "话题标签列表" },
        is_ad: { type: "boolean", description: "是否广告/推广内容" },
      },
      required: ["platform", "body"],
    },
  },
  {
    name: "list_skills",
    description: "列出所有内置海外社媒运营技能手册。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "load_skill",
    description:
      "加载指定内置运营技能手册的完整执行规范（如 comments / comment_reply / publishing / reels_scripting / review）。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "技能名" },
      },
      required: ["name"],
    },
  },
  {
    name: "list_workspace_media",
    description: "扫描当前工作区本地文件夹里的视频、图片、音频与字幕素材（不上传云端）。",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "最多返回条数（默认 50）" },
      },
    },
  },
  {
    name: "probe_media",
    description: "解析工作区内本地音视频文件的时长、分辨率与编码格式。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "本地素材文件路径（须在工作区授权目录内）" },
      },
      required: ["path"],
    },
  },
  {
    name: "propose_publish",
    description:
      "生成一条待人工签核的社媒发布卡（冻结文案、多账号目标与本地素材路径，绝不跳过人签直接发布）。先调用 list_connections 获取目标账号的 connectionId 并放入 targets；多平台发布同一素材请合并为单次调用。",
    inputSchema: {
      type: "object",
      properties: {
        targets: {
          type: "array",
          description: "目标账号列表（推荐，优先使用 list_connections 返回的 connectionId）",
          items: {
            type: "object",
            properties: {
              connectionId: { type: "string", description: "目标账号的 connectionId" },
              platform: {
                type: "string",
                description:
                  "平台名（如 tiktok / youtube / instagram / facebook / threads / x / pinterest / linkedin）",
              },
              handle: { type: "string", description: "可选账号展示名或 @handle" },
              title: { type: "string", description: "可选单账号标题覆盖" },
              body: { type: "string", description: "可选单账号正文覆盖" },
              hashtags: {
                type: "array",
                items: { type: "string" },
                description: "可选单账号标签覆盖",
              },
              scheduleAt: {
                type: ["string", "null"],
                description: "可选单账号 ISO-8601 定时发布时间",
              },
              options: {
                type: "object",
                description:
                  "可选平台高级参数（如 TikTok isAigc / privacyLevel，YouTube visibility / madeForKids 等）",
              },
            },
            required: ["connectionId", "platform"],
          },
        },
        platforms: {
          type: "array",
          items: { type: "string" },
          description:
            '兼容简写：目标平台列表（如 ["tiktok", "youtube"]），未传 targets 时自动匹配当前空间对应账号',
        },
        title: { type: "string", description: "可选标题（YouTube / Pinterest 建议填写）" },
        body: { type: "string", description: "默认正文文案" },
        caption: { type: "string", description: "兼容别名：正文文案（同 body）" },
        mediaPaths: {
          type: "array",
          items: { type: "string" },
          description: "本机素材文件路径列表（相对工作区或授权目录绝对路径）",
        },
        coverPath: {
          type: "string",
          description: "可选本机视频封面图片路径（如 ep15.jpg）",
        },
        hashtags: { type: "array", items: { type: "string" }, description: "话题标签列表" },
        scheduleAt: {
          type: "string",
          description: "可选默认 ISO-8601 定时发布时间（带时区）；留空表示审核后立即发布",
        },
        why: { type: "string", description: "可选发布说明或依据" },
        summary: { type: "string", description: "签核卡片摘要" },
      },
    },
  },
  {
    name: "withdraw_card",
    description:
      "撤回一张尚未被用户签字（status=pending）的签核卡（如选错账号、漏填封面或定时时间，撤回后方可重新提议）。已签字的卡不可撤回。",
    inputSchema: {
      type: "object",
      properties: {
        cardId: { type: "string", description: "待撤回的签核卡 ID（如 apr_xxx）" },
        reason: { type: "string", description: "可选撤回原因" },
      },
      required: ["cardId"],
    },
  },
  {
    name: "propose_comment_reply",
    description: "生成一条待人工签核的评论回复卡（绝不跳过人签直接发出评论回复）。",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", description: "平台名" },
        accountId: { type: "string", description: "社媒账号 connectionId" },
        commentId: { type: "string", description: "目标评论 ID" },
        commentAuthor: { type: "string", description: "评论作者名" },
        commentExcerpt: { type: "string", description: "原评论摘录" },
        replyText: { type: "string", description: "拟回复内容" },
      },
      required: ["platform", "accountId", "commentId", "replyText"],
    },
  },
  {
    name: "list_scheduled_tasks",
    description: "列出当前工作区的本地定时任务清单。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_scheduled_task",
    description:
      "在当前工作区创建一条本地定时任务（存本机 SQLite，支持每天/工作日/每周/间隔等自然语言周期）。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "任务标题" },
        prompt: { type: "string", description: "到期时要执行的完整指令" },
        scheduleText: {
          type: "string",
          description:
            "定时周期描述（如「每天 09:00」「工作日 09:30」「每 2 小时」「每周一三五 09:00」）",
        },
      },
      required: ["title", "prompt", "scheduleText"],
    },
  },
];

export interface LumiMcpDeps {
  sqlite: DatabaseSync;
  lumiCloud: LumiCloudAccountStore;
  resolveActiveRunId?: (sessionId: string) => string | null;
  onApprovalCreated?: (input: {
    sessionId: string;
    runId?: string | null;
    approvalId: string;
    kind: ApprovalKind;
    summary: string;
  }) => void;
}

function asTextResult(
  data: unknown,
  isError = false,
): { content: Array<{ type: "text"; text: string }>; isError?: boolean } {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return {
    content: [{ type: "text" as const, text }],
    ...(isError ? { isError: true } : {}),
  };
}

async function callCloudJson(
  lumiCloud: LumiCloudAccountStore,
  input: {
    method: "GET" | "POST";
    apiPath: string;
    queryString?: string;
    body?: Record<string, unknown>;
  },
): Promise<{ ok: boolean; status: number; data: unknown }> {
  if (!lumiCloud.isSignedIn()) {
    return {
      ok: false,
      status: 401,
      data: { error: "当前尚未登录 Lumi 账号，请先在 Lumi Desktop 登录账号后再读取云端数据。" },
    };
  }
  const encodedBody = input.body ? new TextEncoder().encode(JSON.stringify(input.body)) : null;
  const res = await lumiCloud.proxyRequest({
    method: input.method,
    apiPath: input.apiPath,
    queryString: input.queryString,
    body: encodedBody ? encodedBody.buffer : null,
    contentType: input.body ? "application/json" : null,
  });
  const text = new TextDecoder("utf-8").decode(res.body);
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // 保留原文
  }
  return { ok: res.status >= 200 && res.status < 300, status: res.status, data };
}

export async function executeLumiMcpTool(
  deps: LumiMcpDeps,
  ctx: { workspaceId: string; sessionId?: string; runId?: string },
  toolName: string,
  rawArgs: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const ws = getWorkspace(deps.sqlite, ctx.workspaceId);
  if (!ws) {
    return asTextResult({ error: `找不到工作区: ${ctx.workspaceId}` }, true);
  }

  switch (toolName) {
    case "list_connections": {
      if (!deps.lumiCloud.isSignedIn()) {
        return asTextResult(
          { error: "当前尚未登录 Lumi 账号，无法查询已绑定社媒账号，请先登录 Lumi 账号。" },
          true,
        );
      }
      const platformFilter =
        typeof rawArgs.platform === "string" ? rawArgs.platform.trim().toLowerCase() : "";
      const conns = await deps.lumiCloud.fetchWorkspaceConnections(ws.id);
      const active = conns
        .filter((c) => !c.disabled)
        .filter((c) => !platformFilter || c.platform.toLowerCase() === platformFilter);
      return asTextResult({ workspaceId: ws.id, count: active.length, connections: active });
    }

    case "fetch_comments": {
      const connectionId =
        typeof rawArgs.connectionId === "string" ? rawArgs.connectionId.trim() : "";
      const platform =
        typeof rawArgs.platform === "string" ? rawArgs.platform.trim().toLowerCase() : "";
      const postId = typeof rawArgs.postId === "string" ? rawArgs.postId.trim() : "";
      const tab = typeof rawArgs.tab === "string" ? rawArgs.tab.trim() : "all";
      const q = typeof rawArgs.q === "string" ? rawArgs.q.trim() : "";
      const limit =
        typeof rawArgs.limit === "number" && Number.isFinite(rawArgs.limit)
          ? Math.min(Math.max(Math.round(rawArgs.limit), 1), 80)
          : 30;
      const pullFresh = rawArgs.pullFresh === true;

      if (pullFresh && connectionId && postId) {
        await callCloudJson(deps.lumiCloud, {
          method: "POST",
          apiPath: `workspaces/${encodeURIComponent(ws.id)}/comments/pull`,
          body: { connectionId, postId },
        });
      }

      const qs = new URLSearchParams();
      if (connectionId) qs.set("connectionId", connectionId);
      if (platform) qs.set("platform", platform);
      if (postId) qs.set("postId", postId);
      if (tab) qs.set("tab", tab);
      if (q) qs.set("q", q);
      qs.set("limit", String(limit));

      const res = await callCloudJson(deps.lumiCloud, {
        method: "GET",
        apiPath: `workspaces/${encodeURIComponent(ws.id)}/comments`,
        queryString: `?${qs.toString()}`,
      });
      if (!res.ok) {
        return asTextResult(res.data, true);
      }
      return asTextResult(res.data);
    }

    case "list_posts": {
      const connectionId =
        typeof rawArgs.connectionId === "string" ? rawArgs.connectionId.trim() : "";
      if (!connectionId) {
        return asTextResult({ error: "缺少 connectionId，请先调用 list_connections 获取" }, true);
      }
      const limit =
        typeof rawArgs.limit === "number" && Number.isFinite(rawArgs.limit)
          ? Math.min(Math.max(Math.round(rawArgs.limit), 1), 50)
          : 20;
      const qs = new URLSearchParams({ connectionId, limit: String(limit) });
      const res = await callCloudJson(deps.lumiCloud, {
        method: "GET",
        apiPath: `workspaces/${encodeURIComponent(ws.id)}/comments/posts`,
        queryString: `?${qs.toString()}`,
      });
      return asTextResult(res.data, !res.ok);
    }

    case "get_analytics": {
      const qs = new URLSearchParams();
      if (typeof rawArgs.start === "string" && rawArgs.start.trim()) {
        qs.set("start", rawArgs.start.trim());
      }
      if (typeof rawArgs.end === "string" && rawArgs.end.trim()) {
        qs.set("end", rawArgs.end.trim());
      }
      if (typeof rawArgs.connectionId === "string" && rawArgs.connectionId.trim()) {
        qs.set("connectionId", rawArgs.connectionId.trim());
      }
      const res = await callCloudJson(deps.lumiCloud, {
        method: "GET",
        apiPath: `workspaces/${encodeURIComponent(ws.id)}/analytics`,
        queryString: qs.size > 0 ? `?${qs.toString()}` : "",
      });
      return asTextResult(res.data, !res.ok);
    }

    case "search_knowledge": {
      const query = typeof rawArgs.query === "string" ? rawArgs.query.trim() : "";
      const q = query.toLowerCase();
      const cloudDocs = deps.lumiCloud.isSignedIn()
        ? await deps.lumiCloud.fetchWorkspaceKnowledge(ws.id)
        : [];
      const matchedCloud = cloudDocs
        .filter(
          (d) =>
            !q ||
            d.title.toLowerCase().includes(q) ||
            d.content.toLowerCase().includes(q) ||
            d.filename.toLowerCase().includes(q),
        )
        .slice(0, 8)
        .map((d) => ({
          source: "cloud",
          area: d.area,
          filename: d.filename,
          title: d.title,
          content: d.content.slice(0, 2000),
        }));
      const localHits = searchKnowledgeDocs(deps.sqlite, ws.id, query).map((h) => ({
        source: "local",
        title: h.doc.title,
        category: h.doc.category,
        snippets: h.snippets,
      }));
      return asTextResult({
        cloudDocs: matchedCloud,
        localDocs: localHits,
      });
    }

    case "platform_capability": {
      const plat = typeof rawArgs.platform === "string" ? rawArgs.platform.trim() : "";
      if (plat) {
        const spec = getPlatformSpec(plat);
        return spec ? asTextResult(spec) : asTextResult({ error: `不支持的平台: ${plat}` }, true);
      }
      return asTextResult(listPlatformSpecs());
    }

    case "review_content": {
      const platform = typeof rawArgs.platform === "string" ? rawArgs.platform.trim() : "";
      const body = typeof rawArgs.body === "string" ? rawArgs.body : "";
      if (!platform || !body) {
        return asTextResult({ error: "缺少 platform 或 body" }, true);
      }
      const res = reviewContent({
        platform,
        title: typeof rawArgs.title === "string" ? rawArgs.title : undefined,
        body,
        hashtags: Array.isArray(rawArgs.hashtags)
          ? rawArgs.hashtags.filter((h): h is string => typeof h === "string")
          : undefined,
        is_ad: rawArgs.is_ad === true,
      });
      return asTextResult(res);
    }

    case "list_skills": {
      return asTextResult({ skills: listBuiltinSkills() });
    }

    case "load_skill": {
      const name = typeof rawArgs.name === "string" ? rawArgs.name.trim() : "";
      const loaded = name ? loadBuiltinSkill(name) : null;
      if (!loaded) {
        return asTextResult({ error: `未找到技能: ${name}` }, true);
      }
      return asTextResult({ name: loaded.meta.name, content: loaded.content });
    }

    case "list_workspace_media": {
      const limit =
        typeof rawArgs.limit === "number" && Number.isFinite(rawArgs.limit)
          ? Math.min(Math.max(Math.round(rawArgs.limit), 1), 200)
          : 50;
      const items = scanLocalMediaDir(ws.rootDir, limit);
      return asTextResult({ rootDir: ws.rootDir, count: items.length, items });
    }

    case "probe_media": {
      const p = typeof rawArgs.path === "string" ? rawArgs.path.trim() : "";
      if (!p) return asTextResult({ error: "缺少 path" }, true);
      try {
        const result = await probeMediaFile(p, [ws.rootDir, ...ws.extraMountDirs]);
        return asTextResult(result);
      } catch (err) {
        return asTextResult({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    }

    case "propose_publish": {
      const normalized = await normalizeProposePublishInput({
        rawArgs,
        workspace: ws,
        lumiCloud: deps.lumiCloud,
      });
      if (!normalized.ok) {
        return asTextResult({ error: normalized.error }, true);
      }
      const approvalId = makeId("apr");
      const sessionId = ctx.sessionId ?? makeId("ses");
      const activeRunId =
        ctx.runId ?? (ctx.sessionId ? (deps.resolveActiveRunId?.(ctx.sessionId) ?? null) : null);
      if (activeRunId) {
        const existingPending = listPendingApprovalsByRun(
          deps.sqlite,
          activeRunId,
          "social_publish",
        );
        const first = existingPending[0];
        if (first) {
          return asTextResult(
            {
              error: `本轮已存在待审核发布卡 ${first.id}。多账号发布请合并为单次 propose_publish 调用（把全部账号放进 targets 数组）；如需调整方案，请先调用 withdraw_card 撤回旧卡后再重新提交。`,
            },
            true,
          );
        }
      }
      const card = createApproval(deps.sqlite, {
        id: approvalId,
        workspaceId: ws.id,
        sessionId,
        runId: activeRunId,
        kind: "social_publish",
        idempotencyKey: `pub_${approvalId}`,
        summary: normalized.summary,
        frozenPayload: normalized.payload,
      });
      deps.onApprovalCreated?.({
        sessionId,
        runId: activeRunId,
        approvalId: card.id,
        kind: "social_publish",
        summary: card.summary,
      });
      return asTextResult({
        approvalId: card.id,
        status: card.status,
        summary: card.summary,
        targets: normalized.payload.targets.map((t) => ({
          connectionId: t.connectionId,
          platform: t.platform,
          handle: t.handle,
        })),
        preflightWarns: normalized.payload.preflightWarns ?? [],
        note: "已生成本地待签核发布卡并推送至对话，需由用户点击通过审核后才会上传素材并执行外发。",
      });
    }

    case "withdraw_card": {
      const cardId = typeof rawArgs.cardId === "string" ? rawArgs.cardId.trim() : "";
      if (!cardId) {
        return asTextResult({ error: "缺少 cardId" }, true);
      }
      const existing = getApproval(deps.sqlite, cardId);
      if (!existing || existing.workspaceId !== ws.id) {
        return asTextResult({ error: `找不到签核卡: ${cardId}` }, true);
      }
      if (existing.status !== "pending") {
        return asTextResult(
          { error: `签核卡 ${cardId} 当前状态为 ${existing.status}，仅待审核状态可撤回` },
          true,
        );
      }
      const reason = typeof rawArgs.reason === "string" ? rawArgs.reason.trim() : undefined;
      const updated = transitionApproval(deps.sqlite, {
        id: existing.id,
        expectedVersion: existing.version,
        event: { type: "withdraw" },
        ...(reason ? { result: { withdrawReason: reason } } : {}),
      });
      return asTextResult({
        approvalId: updated.id,
        status: updated.status,
        note: "已撤回待审签核卡，可以重新提议。",
      });
    }

    case "propose_comment_reply": {
      const platform = typeof rawArgs.platform === "string" ? rawArgs.platform.trim() : "";
      const accountId = typeof rawArgs.accountId === "string" ? rawArgs.accountId.trim() : "";
      const commentId = typeof rawArgs.commentId === "string" ? rawArgs.commentId.trim() : "";
      const replyText = typeof rawArgs.replyText === "string" ? rawArgs.replyText.trim() : "";
      if (!platform || !accountId || !commentId || !replyText) {
        return asTextResult({ error: "缺少 platform / accountId / commentId / replyText" }, true);
      }
      const approvalId = makeId("apr");
      const sessionId = ctx.sessionId ?? makeId("ses");
      const activeRunId =
        ctx.runId ?? (ctx.sessionId ? (deps.resolveActiveRunId?.(ctx.sessionId) ?? null) : null);
      const author =
        typeof rawArgs.commentAuthor === "string" ? rawArgs.commentAuthor.trim() : "粉丝";
      const excerpt =
        typeof rawArgs.commentExcerpt === "string" ? rawArgs.commentExcerpt.trim() : "";
      const card = createApproval(deps.sqlite, {
        id: approvalId,
        workspaceId: ws.id,
        sessionId,
        runId: activeRunId,
        kind: "comment_reply",
        idempotencyKey: `cmt_${commentId}_${approvalId}`,
        summary: `回复 ${platform} 评论（${author}）：${replyText.slice(0, 40)}`,
        frozenPayload: {
          platform,
          accountId,
          commentId,
          authorName: author,
          originalComment: excerpt,
          commentAuthor: author,
          commentExcerpt: excerpt,
          replyText,
        },
      });
      deps.onApprovalCreated?.({
        sessionId,
        runId: activeRunId,
        approvalId: card.id,
        kind: "comment_reply",
        summary: card.summary,
      });
      return asTextResult({
        approvalId: card.id,
        status: card.status,
        summary: card.summary,
        note: "已生成本地待签核评论回复卡并推送至对话，需由用户签字确认后才会发出。",
      });
    }

    case "list_scheduled_tasks": {
      const tasks = listLocalTasks(deps.sqlite, ws.id).map((t) => ({
        id: t.id,
        title: t.name,
        status: t.status,
        enabled: t.enabled,
        nextRunAt: t.nextRunAt ? new Date(t.nextRunAt).toISOString() : null,
        lastSummary: t.lastSummary,
      }));
      return asTextResult({ count: tasks.length, tasks });
    }

    case "create_scheduled_task": {
      const title = typeof rawArgs.title === "string" ? rawArgs.title.trim() : "";
      const prompt = typeof rawArgs.prompt === "string" ? rawArgs.prompt.trim() : "";
      const scheduleText =
        typeof rawArgs.scheduleText === "string" ? rawArgs.scheduleText.trim() : "";
      if (!title || !prompt || !scheduleText) {
        return asTextResult({ error: "缺少 title / prompt / scheduleText" }, true);
      }
      const schedule = parseNaturalScheduleText(scheduleText);
      if (!schedule) {
        return asTextResult(
          {
            error: `无法识别定时周期「${scheduleText}」，请使用例如「每天 09:00」「工作日 09:30」「每 2 小时」`,
          },
          true,
        );
      }
      const nextRunAt = computeNextRunTimestamps(schedule, Date.now(), 1)[0] ?? null;
      const created = createLocalTask(deps.sqlite, {
        id: makeId("tsk"),
        workspaceId: ws.id,
        name: title,
        prompt,
        intervalMinutes: deriveIntervalMinutes(schedule),
        enabled: true,
        status: "pending",
        scheduleJson: JSON.stringify(schedule),
        sessionMode: "isolated",
        overlapPolicy: "skip",
        deliveryPolicyJson: JSON.stringify({ mode: "always", channels: ["in_app"] }),
        nextRunAt,
      });
      return asTextResult({
        id: created.id,
        title: created.name,
        schedule: schedule.label ?? formatLocalScheduleLabel(schedule),
        nextRunAt: created.nextRunAt ? new Date(created.nextRunAt).toISOString() : null,
      });
    }

    default:
      return asTextResult({ error: `未知 Lumi MCP 工具: ${toolName}` }, true);
  }
}

/** 处理单条 MCP JSON-RPC 2.0 请求（Streamable HTTP 协议）。 */
export async function handleLumiMcpRpc(
  deps: LumiMcpDeps,
  ctx: { workspaceId: string; sessionId?: string; runId?: string },
  message: unknown,
): Promise<{ status: number; body?: unknown }> {
  if (!message || typeof message !== "object") {
    return {
      status: 400,
      body: {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC request" },
      },
    };
  }
  const req = message as {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
  };

  // JSON-RPC 通知（无 id，如 notifications/initialized）直接返回 202
  if (req.id === undefined) {
    return { status: 202 };
  }

  const method = req.method ?? "";
  if (method === "initialize") {
    const clientVersion =
      typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : "2025-03-26";
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: clientVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: { name: "lumi", version: "0.1.0" },
        },
      },
    };
  }

  if (method === "ping") {
    return {
      status: 200,
      body: { jsonrpc: "2.0", id: req.id, result: {} },
    };
  }

  if (method === "tools/list") {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id: req.id,
        result: { tools: LUMI_MCP_TOOLS },
      },
    };
  }

  if (method === "tools/call") {
    const name = typeof req.params?.name === "string" ? req.params.name : "";
    const args =
      req.params?.arguments && typeof req.params.arguments === "object"
        ? (req.params.arguments as Record<string, unknown>)
        : {};
    const toolResult = await executeLumiMcpTool(deps, ctx, name, args);
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id: req.id,
        result: toolResult,
      },
    };
  }

  return {
    status: 200,
    body: {
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
  };
}
