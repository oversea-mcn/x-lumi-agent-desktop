import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { KnowledgeToolBridge, TaskToolBridge } from "@lumi-desktop/engine-core";
import { assertPathWithinRoots, runSandboxedShell } from "@lumi-desktop/sandbox";
import { KNOWLEDGE_CATEGORIES, PUBLISH_PLATFORMS } from "@lumi-desktop/shared";
import {
  getPlatformSpec,
  listBuiltinSkills,
  listPlatformSpecs,
  loadBuiltinSkill,
  reviewContent,
} from "@lumi-desktop/tools-lumi";
import {
  detectLocalMediaCapabilities,
  extractVideoKeyframes,
  probeMediaFile,
  scanLocalMediaDir,
} from "@lumi-desktop/tools-media";
import { Type } from "@sinclair/typebox";
import { z } from "zod";

export interface WorkspaceToolEnv {
  workspaceDir: string;
  extraMountDirs: string[];
  knowledge?: KnowledgeToolBridge;
  tasks?: TaskToolBridge;
}

export const PROPOSE_PUBLISH_TOOL_NAME = "propose_publish";
export const PROPOSE_COMMENT_REPLY_TOOL_NAME = "propose_comment_reply";

const listMediaParams = Type.Object({
  maxItems: Type.Optional(Type.Number({ minimum: 1, maximum: 500 })),
});
const listMediaZod = z.object({ maxItems: z.number().int().min(1).max(500).optional() });

const probeMediaParams = Type.Object({
  filePath: Type.String({ description: "相对工作区路径或授权目录内的绝对路径" }),
});
const probeMediaZod = z.object({ filePath: z.string().min(1) });

const extractFramesParams = Type.Object({
  videoPath: Type.String({ description: "视频文件路径" }),
  maxFrames: Type.Optional(Type.Number({ minimum: 1, maximum: 12 })),
});
const extractFramesZod = z.object({
  videoPath: z.string().min(1),
  maxFrames: z.number().int().min(1).max(12).optional(),
});

const readFileParams = Type.Object({ filePath: Type.String() });
const readFileZod = z.object({ filePath: z.string().min(1) });

const writeFileParams = Type.Object({ filePath: Type.String(), content: Type.String() });
const writeFileZod = z.object({ filePath: z.string().min(1), content: z.string() });

const bashParams = Type.Object({
  command: Type.String({ description: "要执行的受控命令" }),
  timeoutSec: Type.Optional(Type.Number({ minimum: 1, maximum: 600 })),
});
const bashZod = z.object({
  command: z.string().min(1),
  timeoutSec: z.number().min(1).max(600).optional(),
});

const platformCapParams = Type.Object({
  platform: Type.Optional(
    Type.String({ description: "如 tiktok / youtube / instagram / x / threads / facebook" }),
  ),
});
const platformCapZod = z.object({ platform: z.string().optional() });

const reviewContentParams = Type.Object({
  platform: Type.String({ description: "目标发布平台" }),
  title: Type.Optional(Type.String()),
  body: Type.String({ description: "正文文案" }),
  hashtags: Type.Optional(Type.Array(Type.String())),
  ai_generated_media: Type.Optional(Type.Boolean()),
  is_ad: Type.Optional(Type.Boolean()),
});
const reviewContentZod = z.object({
  platform: z.string().min(1),
  title: z.string().optional(),
  body: z.string(),
  hashtags: z.array(z.string()).optional(),
  ai_generated_media: z.boolean().optional(),
  is_ad: z.boolean().optional(),
});

const emptyParams = Type.Object({});

const loadSkillParams = Type.Object({
  name: Type.String({
    description: "技能名称，如 reels_scripting / publishing / platform_adapter / review",
  }),
});
const loadSkillZod = z.object({ name: z.string().min(1) });

const searchKnowledgeParams = Type.Object({
  query: Type.String({ description: "检索关键词，留空返回品牌全部知识摘要" }),
});
const searchKnowledgeZod = z.object({ query: z.string().default("") });

const saveKnowledgeParams = Type.Object({
  category: Type.Union(KNOWLEDGE_CATEGORIES.map((c) => Type.Literal(c))),
  title: Type.String({ minLength: 1 }),
  content: Type.String({ minLength: 1 }),
});
const saveKnowledgeZod = z.object({
  category: z.enum(KNOWLEDGE_CATEGORIES),
  title: z.string().min(1),
  content: z.string().min(1),
});

const createTaskParams = Type.Object({
  name: Type.String({ minLength: 1, description: "任务名称，如：每周一素材排期整理" }),
  prompt: Type.String({ minLength: 1, description: "定时触发时执行的运营指令" }),
  intervalMinutes: Type.Number({
    minimum: 10,
    maximum: 43200,
    description: "执行周期（分钟），如每天 1440、每周 10080",
  }),
});
const createTaskZod = z.object({
  name: z.string().min(1),
  prompt: z.string().min(1),
  intervalMinutes: z.number().int().min(10).max(43200),
});

const proposePublishTargetParams = Type.Object({
  connectionId: Type.String({ minLength: 1 }),
  platform: Type.String({ minLength: 1 }),
  handle: Type.Optional(Type.String()),
  title: Type.Optional(Type.String()),
  body: Type.Optional(Type.String()),
  hashtags: Type.Optional(Type.Array(Type.String())),
  scheduleAt: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  options: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

const proposePublishParams = Type.Object({
  targets: Type.Optional(Type.Array(proposePublishTargetParams, { minItems: 1 })),
  platforms: Type.Optional(
    Type.Array(Type.Union(PUBLISH_PLATFORMS.map((p) => Type.Literal(p))), {
      minItems: 1,
    }),
  ),
  title: Type.Optional(Type.String()),
  body: Type.Optional(Type.String()),
  caption: Type.Optional(Type.String()),
  mediaPaths: Type.Optional(Type.Array(Type.String())),
  coverPath: Type.Optional(Type.String()),
  hashtags: Type.Optional(Type.Array(Type.String())),
  scheduleAt: Type.Optional(Type.String()),
  scheduledAt: Type.Optional(Type.String()),
  why: Type.Optional(Type.String()),
});

const proposeCommentReplyParams = Type.Object({
  platform: Type.Union(PUBLISH_PLATFORMS.map((p) => Type.Literal(p))),
  accountId: Type.String({ minLength: 1 }),
  commentId: Type.String({ minLength: 1 }),
  authorName: Type.Optional(Type.String()),
  originalComment: Type.Optional(Type.String()),
  replyText: Type.String({ minLength: 1 }),
});

/** 创建 Lumi 全套垂直本地工具集（均锁在工作区授权目录内）。 */
export function createLumiLocalTools(env: WorkspaceToolEnv): AgentTool[] {
  const allowedRoots = [env.workspaceDir, ...env.extraMountDirs];

  const tools: AgentTool[] = [
    {
      name: "list_workspace_media",
      label: "扫描本地素材",
      description:
        "扫描当前品牌工作区及附加授权目录中的本地视频、图片、音频和字幕文件，返回路径、大小与类型。",
      parameters: listMediaParams,
      execute: async (_id, rawParams): Promise<AgentToolResult> => {
        const params = listMediaZod.parse(rawParams ?? {});
        const maxItems = params.maxItems ?? 100;
        const items = allowedRoots.flatMap((root) => scanLocalMediaDir(root, maxItems));
        const caps = await detectLocalMediaCapabilities();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  workspaceDir: env.workspaceDir,
                  mediaCount: items.length,
                  videoProcessingReady: Boolean(caps.ffmpegPath),
                  items: items.slice(0, maxItems),
                },
                null,
                2,
              ),
            },
          ],
          details: { mediaCount: items.length },
        };
      },
    },
    {
      name: "probe_media",
      label: "解析音视频元数据",
      description: "解析工作区内指定视频/音频文件的时长、分辨率与编码格式。",
      parameters: probeMediaParams,
      execute: async (_id, rawParams): Promise<AgentToolResult> => {
        const params = probeMediaZod.parse(rawParams);
        const target = resolve(env.workspaceDir, params.filePath);
        const info = await probeMediaFile(target, allowedRoots);
        return {
          content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
          details: {
            path: info.path,
            durationSec: info.durationSec ?? null,
            width: info.width ?? null,
            height: info.height ?? null,
          },
        };
      },
    },
    {
      name: "extract_video_frames",
      label: "视频关键帧抽取",
      description: "从工作区本地视频抽取关键帧图片（供模型直接看懂视频画面）。",
      parameters: extractFramesParams,
      execute: async (_id, rawParams): Promise<AgentToolResult> => {
        const params = extractFramesZod.parse(rawParams);
        const target = resolve(env.workspaceDir, params.videoPath);
        const outDir = join(env.workspaceDir, ".lumi-frames", `frames_${Date.now()}`);
        mkdirSync(outDir, { recursive: true });
        const frames = await extractVideoKeyframes({
          videoPath: target,
          outputDir: outDir,
          allowedRoots,
          maxFrames: params.maxFrames ?? 4,
        });
        const content: AgentToolResult["content"] = [
          {
            type: "text",
            text: `已从 ${params.videoPath} 抽取 ${frames.length} 张关键帧：\n${frames.join("\n")}`,
          },
        ];
        for (const framePath of frames.slice(0, 4)) {
          const buf = readFileSync(framePath);
          content.push({
            type: "image",
            mimeType: "image/jpeg",
            data: buf.toString("base64"),
          });
        }
        return { content, details: { frames } };
      },
    },
    {
      name: "platform_capability",
      label: "查询社媒平台规范",
      description:
        "查询 TikTok / YouTube / Instagram / X / Threads / Facebook / LinkedIn / Pinterest / Reddit 的字数上限、标签建议和媒体规格要求。",
      parameters: platformCapParams,
      execute: async (_id, rawParams): Promise<AgentToolResult> => {
        const params = platformCapZod.parse(rawParams ?? {});
        if (params.platform) {
          const spec = getPlatformSpec(params.platform);
          if (!spec) {
            return {
              content: [{ type: "text", text: `暂不支持平台：${params.platform}` }],
              details: { found: false },
              isError: true,
            };
          }
          return {
            content: [{ type: "text", text: JSON.stringify(spec, null, 2) }],
            details: { platform: spec.id },
          };
        }
        const all = listPlatformSpecs();
        return {
          content: [{ type: "text", text: JSON.stringify(all, null, 2) }],
          details: { count: all.length },
        };
      },
    },
    {
      name: "review_content",
      label: "发布前合规体检",
      description:
        "对社媒标题、正文和标签执行确定性合规检查（敏感词、字数超限、隐私 PII 泄露、AI/广告披露检查）。",
      parameters: reviewContentParams,
      execute: async (_id, rawParams): Promise<AgentToolResult> => {
        const params = reviewContentZod.parse(rawParams);
        const result = reviewContent(params);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { hardBlock: result.hard_block, findingsCount: result.findings.length },
        };
      },
    },
    {
      name: "list_skills",
      label: "查看内置运营技能",
      description:
        "列出 Lumi 内置的全部海外社媒专业运营技能（脚本、多平台改写、审稿、选题、评论回复等）。",
      parameters: emptyParams,
      execute: async (): Promise<AgentToolResult> => {
        const skills = listBuiltinSkills().map((s) => ({
          name: s.name,
          description: s.description,
        }));
        return {
          content: [
            { type: "text", text: JSON.stringify({ count: skills.length, skills }, null, 2) },
          ],
          details: { count: skills.length },
        };
      },
    },
    {
      name: "load_skill",
      label: "加载运营技能手册",
      description:
        "按技能名加载完整的运营专家 SOP 指导手册（如 reels_scripting、platform_adapter、publishing、review）。",
      parameters: loadSkillParams,
      execute: async (_id, rawParams): Promise<AgentToolResult> => {
        const params = loadSkillZod.parse(rawParams);
        const loaded = loadBuiltinSkill(params.name);
        if (!loaded) {
          return {
            content: [
              {
                type: "text",
                text: `未找到技能 ${params.name}，请先调 list_skills 查看可用技能名`,
              },
            ],
            details: { found: false },
            isError: true,
          };
        }
        return {
          content: [{ type: "text", text: `# Skill: ${loaded.meta.name}\n\n${loaded.content}` }],
          details: { name: loaded.meta.name },
        };
      },
    },
    {
      name: "read_workspace_file",
      label: "读取工作区文件",
      description: "读取当前工作区授权目录内的文本文件（如脚本、字幕 SRT、品牌说明）。",
      parameters: readFileParams,
      execute: async (_id, rawParams): Promise<AgentToolResult> => {
        const params = readFileZod.parse(rawParams);
        const target = assertPathWithinRoots(
          resolve(env.workspaceDir, params.filePath),
          allowedRoots,
        );
        const text = readFileSync(target, "utf8");
        return {
          content: [{ type: "text", text: text.slice(0, 64_000) }],
          details: { path: target, bytes: Buffer.byteLength(text, "utf8") },
        };
      },
    },
    {
      name: "write_workspace_file",
      label: "写入工作区文件",
      description: "在当前工作区目录内创建或更新文本文件（如运营脚本、字幕、剪辑清单）。",
      parameters: writeFileParams,
      execute: async (_id, rawParams): Promise<AgentToolResult> => {
        const params = writeFileZod.parse(rawParams);
        const target = assertPathWithinRoots(resolve(env.workspaceDir, params.filePath), [
          env.workspaceDir,
        ]);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, params.content, "utf8");
        return {
          content: [{ type: "text", text: `已写入 ${target}` }],
          details: { path: target },
        };
      },
    },
    {
      name: "run_workspace_bash",
      label: "受控执行本机命令",
      description:
        "在受控工作区环境（无密钥环境 + 敏感目录防护）内执行本机命令，如媒体批处理与文件整理。",
      parameters: bashParams,
      execute: async (_id, rawParams, signal?: AbortSignal): Promise<AgentToolResult> => {
        const params = bashZod.parse(rawParams);
        const res = await runSandboxedShell({
          command: params.command,
          workspaceDir: env.workspaceDir,
          extraReadDirs: env.extraMountDirs,
          timeoutMs: (params.timeoutSec ?? 120) * 1000,
          signal,
        });
        const text = [
          `exitCode=${res.exitCode ?? "null"} sandbox=${res.sandboxMode}${res.timedOut ? " (TIMED OUT)" : ""}`,
          res.stdout ? `STDOUT:\n${res.stdout}` : "",
          res.stderr ? `STDERR:\n${res.stderr}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");
        return {
          content: [{ type: "text", text }],
          details: { exitCode: res.exitCode, sandboxMode: res.sandboxMode },
          isError: res.exitCode !== 0 || res.timedOut,
        };
      },
    },
    {
      name: PROPOSE_PUBLISH_TOOL_NAME,
      label: "提议社媒发布签核卡",
      description:
        "将准备好的视频/图文内容提交为【待签核发布卡】，供运营人员核对后手动签字发布。禁止假装已发布。",
      parameters: proposePublishParams,
      replay: "never",
      execute: async (): Promise<AgentToolResult> => ({
        content: [{ type: "text", text: "外发发布只能通过签核卡门禁提议并由人工签字执行。" }],
        details: { blocked: true },
        isError: true,
      }),
    },
    {
      name: PROPOSE_COMMENT_REPLY_TOOL_NAME,
      label: "提议评论回复签核卡",
      description: "将起草好的社媒评论回复提交为【待签核卡片】，供运营人员确认后发出。",
      parameters: proposeCommentReplyParams,
      replay: "never",
      execute: async (): Promise<AgentToolResult> => ({
        content: [{ type: "text", text: "评论回复只能通过签核卡门禁提议并由人工签字执行。" }],
        details: { blocked: true },
        isError: true,
      }),
    },
  ];

  if (env.knowledge) {
    const kb = env.knowledge;
    tools.push(
      {
        name: "search_knowledge",
        label: "检索品牌知识库",
        description: "检索当前品牌工作区的品牌简介、产品卖点、问答 FAQ、语气规范和禁词表。",
        parameters: searchKnowledgeParams,
        execute: async (_id, rawParams): Promise<AgentToolResult> => {
          const params = searchKnowledgeZod.parse(rawParams ?? { query: "" });
          const hits = kb.search(params.query);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    count: hits.length,
                    results: hits.map((h) => ({
                      id: h.doc.id,
                      category: h.doc.category,
                      title: h.doc.title,
                      snippets: h.snippets,
                    })),
                  },
                  null,
                  2,
                ),
              },
            ],
            details: { count: hits.length },
          };
        },
      },
      {
        name: "save_knowledge",
        label: "写入品牌知识库",
        description: "将整理好的品牌调性、产品卖点或常见问答保存到当前品牌知识库，供后续对话复用。",
        parameters: saveKnowledgeParams,
        execute: async (_id, rawParams): Promise<AgentToolResult> => {
          const params = saveKnowledgeZod.parse(rawParams);
          const doc = kb.save(params);
          return {
            content: [{ type: "text", text: `已保存到品牌知识库：「${doc.title}」(${doc.id})` }],
            details: { id: doc.id },
          };
        },
      },
    );
  }

  if (env.tasks) {
    const taskBridge = env.tasks;
    tools.push(
      {
        name: "list_scheduled_tasks",
        label: "查看定时运营任务",
        description: "列出当前品牌工作区已配置的全部定时运营任务及上次执行状态。",
        parameters: emptyParams,
        execute: async (): Promise<AgentToolResult> => {
          const list = taskBridge.list();
          return {
            content: [
              { type: "text", text: JSON.stringify({ count: list.length, tasks: list }, null, 2) },
            ],
            details: { count: list.length },
          };
        },
      },
      {
        name: "create_scheduled_task",
        label: "创建定时运营任务",
        description:
          "为当前品牌工作区创建一个定时自动运行的运营任务（例如定期扫描素材出排期或汇总数据）。",
        parameters: createTaskParams,
        execute: async (_id, rawParams): Promise<AgentToolResult> => {
          const params = createTaskZod.parse(rawParams);
          const created = taskBridge.create(params);
          return {
            content: [
              {
                type: "text",
                text: `已创建定时任务「${created.name}」（每 ${created.intervalMinutes} 分钟执行一次，ID: ${created.id}）`,
              },
            ],
            details: { id: created.id },
          };
        },
      },
    );
  }

  return tools;
}
