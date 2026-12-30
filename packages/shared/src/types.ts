import { z } from "zod";

export const ENGINE_KINDS = [
  "pi",
  "acp-claude",
  "acp-codex",
  "acp-antigravity",
  "acp-gemini",
] as const;
export type EngineKind = (typeof ENGINE_KINDS)[number];
export const engineKindSchema = z.enum(ENGINE_KINDS);

export const EXECUTION_TARGETS = ["local", "wsl"] as const;
export type ExecutionTarget = (typeof EXECUTION_TARGETS)[number];
export const executionTargetSchema = z.enum(EXECUTION_TARGETS);

export const BYOK_PROVIDERS = [
  "openrouter",
  "anthropic",
  "openai",
  "google",
  "deepseek",
  "ollama",
  "openai-compatible",
] as const;
export type ByokProviderId = (typeof BYOK_PROVIDERS)[number];
export const byokProviderSchema = z.enum(BYOK_PROVIDERS);

export type WireApiKind =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

export interface ProviderPreset {
  id: ByokProviderId;
  label: string;
  requiresApiKey: boolean;
  defaultBaseUrl: string;
  defaultModel: string;
  wireApi: WireApiKind;
}

export const PROVIDER_PRESETS: Record<ByokProviderId, ProviderPreset> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    requiresApiKey: true,
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "deepseek/deepseek-v4.1-flash-1214",
    wireApi: "openai-completions",
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    requiresApiKey: true,
    defaultBaseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-5",
    wireApi: "anthropic-messages",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    requiresApiKey: true,
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    wireApi: "openai-responses",
  },
  google: {
    id: "google",
    label: "Google Gemini",
    requiresApiKey: true,
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash",
    wireApi: "google-generative-ai",
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    requiresApiKey: true,
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    wireApi: "openai-completions",
  },
  ollama: {
    id: "ollama",
    label: "Ollama / MLX (本机)",
    requiresApiKey: false,
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5:14b",
    wireApi: "openai-completions",
  },
  "openai-compatible": {
    id: "openai-compatible",
    label: "自定义 OpenAI 兼容",
    requiresApiKey: true,
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    wireApi: "openai-completions",
  },
};

export interface ModelConfig {
  provider: ByokProviderId;
  modelId: string;
  baseUrl?: string;
  wireApi?: WireApiKind;
  contextWindow?: number;
  maxTokens?: number;
}

export const modelConfigSchema = z.object({
  provider: byokProviderSchema,
  modelId: z.string().trim().min(1).max(200),
  baseUrl: z.string().trim().url().optional(),
  wireApi: z
    .enum(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"])
    .optional(),
  contextWindow: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional(),
});

export interface WorkspaceDto {
  id: string;
  name: string;
  brandTag: string;
  rootDir: string;
  extraMountDirs: string[];
  defaultEngine: EngineKind;
  defaultModel: ModelConfig;
  createdAt: number;
  updatedAt: number;
}

export interface SessionDto {
  id: string;
  workspaceId: string;
  title: string;
  engineKind: EngineKind;
  externalSessionId: string | null;
  parentSessionId: string | null;
  pinnedAt?: number | null;
  kind?: "chat" | "task";
  createdAt: number;
  updatedAt: number;
}

export type RunStatus = "running" | "waiting_approval" | "completed" | "failed" | "cancelled";

export interface RunDto {
  id: string;
  sessionId: string;
  workspaceId: string;
  engineKind: EngineKind;
  status: RunStatus;
  prompt: string;
  errorMessage: string | null;
  startedAt: number;
  endedAt: number | null;
}

export interface RuntimeOptionChoice {
  value: string;
  name: string;
}

export interface SessionRuntimeState {
  engineKind: EngineKind;
  supportsSteer: boolean;
  currentModel: string | null;
  models: RuntimeOptionChoice[];
  currentEffort: string | null;
  efforts: RuntimeOptionChoice[];
  contextUsedTokens: number;
  contextWindowTokens: number;
  contextPercent: number;
}

export type LumiRunEvent =
  | { type: "run_started"; runId: string; engineKind: EngineKind; at: number }
  | { type: "text_delta"; runId: string; delta: string; at: number }
  | { type: "thinking_delta"; runId: string; delta: string; at: number }
  | {
      type: "tool_start";
      runId: string;
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
      at: number;
    }
  | {
      type: "tool_end";
      runId: string;
      toolCallId: string;
      toolName: string;
      isError: boolean;
      summary: string;
      at: number;
    }
  | {
      type: "approval_created";
      runId: string;
      approvalId: string;
      kind: ApprovalKind;
      summary: string;
      at: number;
    }
  | { type: "steer_accepted"; runId: string; text: string; at: number }
  | {
      type: "usage_update";
      runId: string;
      usedTokens: number;
      windowTokens: number;
      percent: number;
      at: number;
    }
  | {
      type: "run_done";
      runId: string;
      status: Exclude<RunStatus, "running">;
      error?: string;
      at: number;
    };

export const APPROVAL_KINDS = ["social_publish", "comment_reply", "ad_mutation"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export const approvalKindSchema = z.enum(APPROVAL_KINDS);

export const PUBLISH_PLATFORMS = [
  "tiktok",
  "youtube",
  "instagram",
  "facebook",
  "threads",
  "x",
  "pinterest",
  "linkedin",
] as const;
export type PublishPlatform = (typeof PUBLISH_PLATFORMS)[number];

export const publishMediaItemSchema = z.object({
  localPath: z.string().trim().min(1).optional(),
  assetId: z.string().trim().min(1).optional(),
  url: z.string().trim().min(1).optional(),
  kind: z.enum(["image", "video", "document"]),
  name: z.string().trim().optional(),
  bytes: z.number().nonnegative().nullable().optional(),
  width: z.number().positive().nullable().optional(),
  height: z.number().positive().nullable().optional(),
  durationSec: z.number().positive().nullable().optional(),
});
export type LocalPublishMediaItem = z.infer<typeof publishMediaItemSchema>;

export const publishTargetSchema = z.object({
  connectionId: z.string().trim().min(1),
  platform: z.string().trim().min(1),
  handle: z.string().trim().optional(),
  title: z.string().trim().optional(),
  body: z.string().optional(),
  hashtags: z.array(z.string()).optional(),
  scheduleAt: z.string().nullable().optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});
export type LocalPublishTarget = z.infer<typeof publishTargetSchema>;

export const preflightWarnSchema = z.object({
  code: z.string().min(1),
  level: z.enum(["block", "warn"]),
  message: z.string().min(1),
  connectionId: z.string().optional(),
  platform: z.string().optional(),
});
export type LocalPreflightWarn = z.infer<typeof preflightWarnSchema>;

export const publishPayloadSchema = z
  .object({
    platforms: z.array(z.enum(PUBLISH_PLATFORMS)).optional(),
    targets: z.array(publishTargetSchema).optional(),
    title: z.string().trim().max(300).optional(),
    body: z.string().max(10_000).optional(),
    caption: z.string().max(10_000).optional(),
    media: z.array(publishMediaItemSchema).optional(),
    mediaPaths: z.array(z.string().trim().min(1)).default([]),
    hashtags: z.array(z.string().trim().min(1)).default([]),
    coverPath: z.string().trim().min(1).nullable().optional(),
    coverLocalPath: z.string().trim().min(1).nullable().optional(),
    coverUrl: z.string().trim().min(1).nullable().optional(),
    scheduleAt: z.string().nullable().optional(),
    scheduledAt: z.string().optional(),
    why: z.string().trim().max(1000).optional(),
    preflightWarns: z.array(preflightWarnSchema).optional(),
  })
  .refine(
    (v) =>
      (Array.isArray(v.targets) && v.targets.length > 0) ||
      (Array.isArray(v.platforms) && v.platforms.length > 0),
    { message: "至少需要指定一个目标平台或账号" },
  );
export type PublishPayload = z.infer<typeof publishPayloadSchema>;

export const commentReplyPayloadSchema = z.object({
  platform: z.enum(PUBLISH_PLATFORMS),
  accountId: z.string().trim().min(1),
  commentId: z.string().trim().min(1),
  authorName: z.string().trim().default(""),
  originalComment: z.string().trim().default(""),
  replyText: z.string().trim().min(1).max(2000),
});
export type CommentReplyPayload = z.infer<typeof commentReplyPayloadSchema>;

export const KNOWLEDGE_CATEGORIES = [
  "brand_profile",
  "product",
  "faq",
  "tone_rules",
  "banned_terms",
] as const;
export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number];
export const knowledgeCategorySchema = z.enum(KNOWLEDGE_CATEGORIES);

export interface KnowledgeDocDto {
  id: string;
  workspaceId: string;
  category: KnowledgeCategory;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

export interface ScheduledTaskDto {
  id: string;
  workspaceId: string;
  name: string;
  prompt: string;
  intervalMinutes: number;
  enabled: boolean;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastRunId: string | null;
  lastStatus: string | null;
  lastSummary: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface LocalMediaItem {
  path: string;
  relativePath: string;
  name: string;
  kind: "video" | "image" | "audio" | "subtitle" | "document";
  sizeBytes: number;
  modifiedAt: number;
  durationSec?: number;
  width?: number;
  height?: number;
}
