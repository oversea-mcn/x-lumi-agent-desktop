import type {
  ApprovalKind,
  ByokProviderId,
  CommentReplyPayload,
  EngineKind,
  ExecutionTarget,
  KnowledgeCategory,
  KnowledgeDocDto,
  LumiRunEvent,
  ModelConfig,
  PublishPayload,
  ScheduledTaskDto,
  SessionRuntimeState,
} from "@lumi-desktop/shared";

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
  createdAt: number;
}

export interface SecretResolver {
  getProviderApiKey(provider: ByokProviderId): string | undefined;
}

export interface ApprovalProposalHandler {
  createPublishApproval(input: {
    workspaceId: string;
    sessionId: string;
    runId: string;
    summary: string;
    payload: PublishPayload;
  }): Promise<{ approvalId: string; kind: ApprovalKind; summary: string }>;
  createCommentReplyApproval?(input: {
    workspaceId: string;
    sessionId: string;
    runId: string;
    summary: string;
    payload: CommentReplyPayload;
  }): Promise<{ approvalId: string; kind: ApprovalKind; summary: string }>;
}

export interface KnowledgeToolBridge {
  search(query: string): Array<{ doc: KnowledgeDocDto; snippets: string[] }>;
  save(input: { category: KnowledgeCategory; title: string; content: string }): KnowledgeDocDto;
}

export interface TaskToolBridge {
  list(): ScheduledTaskDto[];
  create(input: { name: string; prompt: string; intervalMinutes: number }): ScheduledTaskDto;
}

export interface McpHttpServerConfig {
  name: string;
  url: string;
  authToken: string;
}

export interface EngineRunRequest {
  runId: string;
  workspaceId: string;
  sessionId: string;
  workspaceDir: string;
  extraMountDirs: string[];
  prompt: string;
  history: ConversationMessage[];
  model: ModelConfig;
  executionTarget?: ExecutionTarget;
  wslDistro?: string;
  systemPrompt: string;
  secrets: SecretResolver;
  approvals: ApprovalProposalHandler;
  knowledge?: KnowledgeToolBridge;
  tasks?: TaskToolBridge;
  /** 挂载给外部 CLI 运行时的 Streamable HTTP MCP 清单（本地 Lumi + 云端 Lumi / 广告 / 自定义 MCP）。 */
  mcpServers?: McpHttpServerConfig[];
  /** 已持久化在本地 SQLite 的外部运行时会话 ID（Claude session_id / Codex threadId / ACP sessionId）。 */
  externalSessionId?: string | null;
  /** 外部运行时首次分配或更新会话 ID 时回调落库，保证 daemon 重启后仍可续聊。 */
  onExternalSessionId?: (externalSessionId: string) => void;
  abortSignal: AbortSignal;
  onEvent: (event: LumiRunEvent) => void;
}

export interface EngineRunResult {
  assistantText: string;
  status: "completed" | "waiting_approval" | "failed" | "cancelled";
  externalSessionId?: string;
  errorMessage?: string;
}

export interface LumiAgentEngine {
  readonly kind: EngineKind;
  runTurn(request: EngineRunRequest): Promise<EngineRunResult>;
  steer?(runId: string, text: string): Promise<boolean>;
  followUp?(runId: string, text: string): Promise<boolean>;
  cancel(runId: string): Promise<void>;
  getSessionRuntimeState?(
    sessionId: string,
    workspaceDir: string,
    options?: { externalSessionId?: string | null; mcpServers?: McpHttpServerConfig[] },
  ): Promise<SessionRuntimeState>;
  setSessionConfig?(
    sessionId: string,
    workspaceDir: string,
    patch: { model?: string; effort?: string },
    options?: { externalSessionId?: string | null; mcpServers?: McpHttpServerConfig[] },
  ): Promise<SessionRuntimeState>;
  /** 仅探测并缓存该运行时可用模型清单（绝不创建业务会话、不挂载云端 MCP）。 */
  probeModelCatalog?(opts?: {
    refresh?: boolean;
    workspaceDir?: string;
  }): Promise<SessionRuntimeState | null>;
}

export interface WslEnvironmentInfo {
  available: boolean;
  distros: string[];
  defaultDistro: string | null;
}

export interface DetectedCliEngine {
  kind: Exclude<EngineKind, "pi">;
  label: string;
  binary: string;
  resolvedPath: string | null;
  available: boolean;
  localAvailable: boolean;
  wslAvailable: boolean;
  wslDistro: string | null;
  wslPath: string | null;
  acpMode: "native" | "adapter";
  adapterPackage?: string;
}
