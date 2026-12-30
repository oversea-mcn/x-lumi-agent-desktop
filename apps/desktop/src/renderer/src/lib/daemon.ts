import type {
  ByokProviderId,
  EngineKind,
  ExecutionTarget,
  KnowledgeCategory,
  KnowledgeDocDto,
  LocalMediaItem,
  LumiRunEvent,
  ModelConfig,
  ScheduledTaskDto,
  SessionDto,
  SessionRuntimeState,
  WorkspaceDto,
} from "@lumi-desktop/shared";

export interface DaemonHealth {
  ok: boolean;
  platform: string;
  arch: string;
  hostKind?: "local" | "wsl";
  wslDistro?: string | null;
  activeRuns: number;
  wsl?: {
    available: boolean;
    distros: string[];
    defaultDistro: string | null;
  };
  media: {
    ffmpegPath: string | null;
    ffprobePath: string | null;
    bundled: boolean;
    hardwareEncoder: string;
  };
  cliEngines: Array<{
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
  }>;
}

export interface HostStatusInfo {
  activeTarget: ExecutionTarget;
  activeDistro: string | null;
  activeDaemonUrl: string;
  localDaemonUrl: string;
  wslDaemonUrl: string | null;
  localReady: boolean;
  wsl: {
    available: boolean;
    distros: string[];
    defaultDistro: string | null;
    ready: boolean;
  };
}

export interface ProviderItem {
  provider: ByokProviderId;
  label: string;
  requiresApiKey: boolean;
  wireApi: string;
  baseUrl: string;
  defaultModel: string;
  hasApiKey: boolean;
}

export interface SkillItem {
  name: string;
  description: string;
}

export interface PersistedToolTrace {
  id: string;
  name: string;
  status: "running" | "ok" | "error";
  summary?: string;
}

export interface MessageItem {
  id: number;
  sessionId: string;
  runId: string | null;
  role: "user" | "assistant" | "system";
  contentText: string;
  meta?: {
    status?: string;
    engineKind?: string;
    thinking?: string;
    toolTraces?: PersistedToolTrace[];
    error?: string;
  };
  createdAt: number;
}

export interface ApprovalItem {
  id: string;
  workspaceId: string;
  sessionId: string;
  runId: string | null;
  kind: string;
  status: "pending" | "approved" | "executing" | "succeeded" | "failed" | "rejected" | "withdrawn";
  version: number;
  idempotencyKey: string;
  summary: string;
  frozenPayload: {
    platforms?: string[];
    platform?: string;
    title?: string;
    caption?: string;
    replyText?: string;
    originalComment?: string;
    mediaPaths?: string[];
    hashtags?: string[];
  };
  errorMessage: string | null;
  createdAt: number;
}

export interface SocialAccountItem {
  id: string;
  platform: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
  status: "active" | "expired" | "error";
  followersCount?: number;
}

export interface SocialCommentItem {
  id: string;
  accountId: string;
  platform: string;
  postId: string;
  postTitle?: string;
  authorName: string;
  text: string;
  createdAt: string;
  replied: boolean;
}

export interface LumiCloudAccount {
  signedIn: boolean;
  siteOrigin: string;
  user: {
    userId: string;
    email: string;
    tenantId: string;
    tenantName: string;
    role: string;
  } | null;
  workspaces: Array<{ id: string; name: string }>;
  connections: Array<{
    id: string;
    platform: string;
    username: string;
    displayName: string;
    status: "active" | "expired" | "error";
  }>;
  syncedAt: number | null;
  syncError: string | null;
}

let cachedBaseUrl = "http://127.0.0.1:18700";
const baseUrlListeners = new Set<() => void>();

function updateCachedBaseUrl(next: string): string {
  if (next && next !== cachedBaseUrl) {
    cachedBaseUrl = next;
    for (const listener of baseUrlListeners) {
      listener();
    }
  }
  return cachedBaseUrl;
}

export function getDaemonBaseUrlSnapshot(): string {
  return cachedBaseUrl;
}

export function subscribeDaemonBaseUrl(listener: () => void): () => void {
  baseUrlListeners.add(listener);
  return () => {
    baseUrlListeners.delete(listener);
  };
}

export async function resolveDaemonBaseUrl(): Promise<string> {
  if (window.lumiDesktop) {
    const next = await window.lumiDesktop.getDaemonUrl();
    return updateCachedBaseUrl(next);
  }
  return cachedBaseUrl;
}

async function resolveBaseUrl(): Promise<string> {
  return resolveDaemonBaseUrl();
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const base = await resolveBaseUrl();
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `请求失败 (${res.status})`);
  }
  return data;
}

export const daemonApi = {
  getMediaFileUrl: (workspaceId: string, filePath: string) =>
    `${cachedBaseUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/media/file?path=${encodeURIComponent(filePath)}`,
  getHostStatus: async (): Promise<HostStatusInfo | null> => {
    if (!window.lumiDesktop) return null;
    const status = await window.lumiDesktop.getHostStatus();
    updateCachedBaseUrl(status.activeDaemonUrl);
    return status;
  },
  switchHost: async (target: ExecutionTarget, distro?: string | null): Promise<HostStatusInfo> => {
    if (!window.lumiDesktop) {
      throw new Error("请在桌面端切换宿主环境");
    }
    const status = await window.lumiDesktop.switchHost({ target, distro });
    updateCachedBaseUrl(status.activeDaemonUrl);
    return status;
  },
  getHealth: () => requestJson<DaemonHealth>("/healthz"),
  getLumiAccount: () => requestJson<LumiCloudAccount>("/api/lumi-account"),
  syncLumiAccount: () =>
    requestJson<LumiCloudAccount>("/api/lumi-account/sync", { method: "POST" }),
  signInWithGoogle: async (siteOrigin?: string) => {
    if (!window.lumiDesktop) {
      throw new Error("请在桌面端窗口内登录");
    }
    return window.lumiDesktop.signInWithGoogle(siteOrigin);
  },
  sendEmailCode: async (email: string, siteOrigin?: string) => {
    if (!window.lumiDesktop) {
      throw new Error("请在桌面端窗口内登录");
    }
    return window.lumiDesktop.sendEmailCode({ email, siteOrigin });
  },
  verifyEmailCode: async (email: string, code: string, siteOrigin?: string) => {
    if (!window.lumiDesktop) {
      throw new Error("请在桌面端窗口内登录");
    }
    return window.lumiDesktop.verifyEmailCode({ email, code, siteOrigin });
  },
  signOutLumiAccount: async () => {
    if (window.lumiDesktop) {
      await window.lumiDesktop.signOutLumiAccount();
      return;
    }
    await requestJson("/api/lumi-account/session", { method: "DELETE" });
  },
  listSkills: () => requestJson<{ skills: SkillItem[] }>("/api/skills"),
  getProviders: () =>
    requestJson<{ providers: ProviderItem[]; hasLumipathToken: boolean }>("/api/providers"),
  saveProvider: async (payload: {
    provider: ByokProviderId;
    apiKey: string;
    baseUrl: string;
    defaultModel: string;
  }) => {
    if (window.lumiDesktop) {
      await window.lumiDesktop.saveProviderSecret(payload);
      return;
    }
    await requestJson(`/api/providers/${payload.provider}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },
  saveLumipathToken: async (token: string) => {
    if (window.lumiDesktop) {
      await window.lumiDesktop.saveLumipathToken(token);
      return;
    }
    await requestJson("/api/integrations/lumipath", {
      method: "PUT",
      body: JSON.stringify({ token }),
    });
  },
  listWorkspaces: () => requestJson<{ workspaces: WorkspaceDto[] }>("/api/workspaces"),
  ensureCloudWorkspace: (payload: {
    cloudWorkspaceId: string;
    name: string;
    rootDir?: string;
    defaultEngine?: EngineKind;
    defaultModel?: ModelConfig;
  }) =>
    requestJson<{ workspace: WorkspaceDto; sessions: SessionDto[] }>(
      "/api/workspaces/ensure-cloud",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  updateWorkspace: (
    workspaceId: string,
    payload: Partial<{
      name: string;
      rootDir: string;
      defaultEngine: EngineKind;
      defaultModel: ModelConfig;
    }>,
  ) =>
    requestJson<{ workspace: WorkspaceDto }>(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  createWorkspace: (payload: {
    name: string;
    brandTag?: string;
    rootDir: string;
    defaultEngine?: EngineKind;
    defaultModel?: ModelConfig;
  }) =>
    requestJson<{ workspace: WorkspaceDto; defaultSession: SessionDto }>("/api/workspaces", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listWorkspaceMedia: (workspaceId: string) =>
    requestJson<{ rootDir: string; items: LocalMediaItem[] }>(
      `/api/workspaces/${workspaceId}/media`,
    ),
  fetchLocalMediaFile: async (workspaceId: string, filePath: string, name: string) => {
    const base = await resolveDaemonBaseUrl();
    const res = await fetch(
      `${base}/api/workspaces/${encodeURIComponent(workspaceId)}/media/file?path=${encodeURIComponent(filePath)}`,
    );
    if (!res.ok) throw new Error(`读取本地素材失败 (${res.status})`);
    const blob = await res.blob();
    return new File([blob], name, { type: blob.type || "application/octet-stream" });
  },
  listKnowledge: (workspaceId: string) =>
    requestJson<{ docs: KnowledgeDocDto[] }>(`/api/workspaces/${workspaceId}/knowledge`),
  createKnowledge: (
    workspaceId: string,
    payload: { category: KnowledgeCategory; title: string; content: string },
  ) =>
    requestJson<{ doc: KnowledgeDocDto }>(`/api/workspaces/${workspaceId}/knowledge`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateKnowledge: (
    id: string,
    payload: Partial<{ category: KnowledgeCategory; title: string; content: string }>,
  ) =>
    requestJson<{ doc: KnowledgeDocDto }>(`/api/knowledge/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteKnowledge: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/knowledge/${id}`, { method: "DELETE" }),
  listTasks: (workspaceId: string) =>
    requestJson<{ tasks: ScheduledTaskDto[] }>(`/api/workspaces/${workspaceId}/tasks`),
  createTask: (
    workspaceId: string,
    payload: { name: string; prompt: string; intervalMinutes: number; enabled?: boolean },
  ) =>
    requestJson<{ task: ScheduledTaskDto }>(`/api/workspaces/${workspaceId}/tasks`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTask: (
    id: string,
    payload: Partial<{ name: string; prompt: string; intervalMinutes: number; enabled: boolean }>,
  ) =>
    requestJson<{ task: ScheduledTaskDto }>(`/api/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteTask: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/tasks/${id}`, { method: "DELETE" }),
  runTaskNow: (id: string) =>
    requestJson<{ runId: string; sessionId: string }>(`/api/tasks/${id}/run`, { method: "POST" }),
  listSocialAccounts: () =>
    requestJson<{ connected: boolean; accounts: SocialAccountItem[]; error?: string }>(
      "/api/lumipath/accounts",
    ),
  listSocialComments: (accountId?: string) =>
    requestJson<{ connected: boolean; comments: SocialCommentItem[]; error?: string }>(
      accountId
        ? `/api/lumipath/comments?accountId=${encodeURIComponent(accountId)}`
        : "/api/lumipath/comments",
    ),
  proposeCommentReply: (
    workspaceId: string,
    payload: {
      platform: string;
      accountId: string;
      commentId: string;
      authorName: string;
      originalComment: string;
      replyText: string;
    },
  ) =>
    requestJson<{ approval: ApprovalItem }>(
      `/api/workspaces/${workspaceId}/approvals/comment-reply`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  listSessions: (workspaceId: string) =>
    requestJson<{ sessions: SessionDto[] }>(`/api/workspaces/${workspaceId}/sessions`),
  createSession: (workspaceId: string, title: string, engineKind?: EngineKind) =>
    requestJson<{ session: SessionDto }>(`/api/workspaces/${workspaceId}/sessions`, {
      method: "POST",
      body: JSON.stringify({ title, engineKind }),
    }),
  listMessages: (sessionId: string) =>
    requestJson<{ messages: MessageItem[] }>(`/api/sessions/${sessionId}/messages`),
  getSessionRuntimeState: (sessionId: string, engineKind: EngineKind) =>
    requestJson<SessionRuntimeState>(
      `/api/sessions/${sessionId}/runtime-state?engineKind=${encodeURIComponent(engineKind)}`,
    ),
  updateSessionRuntimeState: (
    sessionId: string,
    payload: { engineKind: EngineKind; model?: string; effort?: string },
  ) =>
    requestJson<SessionRuntimeState>(`/api/sessions/${sessionId}/runtime-state`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  startTurn: (
    sessionId: string,
    payload: {
      prompt: string;
      engineKind?: EngineKind;
      model?: ModelConfig;
      executionTarget?: ExecutionTarget;
      wslDistro?: string;
    },
  ) =>
    requestJson<{ runId: string }>(`/api/sessions/${sessionId}/turns`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  steerRun: (runId: string, text: string) =>
    requestJson<{ ok: boolean }>(`/api/runs/${runId}/steer`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  cancelRun: (runId: string) =>
    requestJson<{ ok: boolean }>(`/api/runs/${runId}/cancel`, { method: "POST" }),
  listApprovals: (workspaceId?: string) =>
    requestJson<{ approvals: ApprovalItem[] }>(
      workspaceId ? `/api/approvals?workspaceId=${workspaceId}` : "/api/approvals",
    ),
  signApproval: (id: string, version: number) =>
    requestJson<{ approval: ApprovalItem }>(`/api/approvals/${id}/sign`, {
      method: "POST",
      body: JSON.stringify({ version, by: "owner" }),
    }),
  rejectApproval: (id: string, version: number) =>
    requestJson<{ approval: ApprovalItem }>(`/api/approvals/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ version, by: "owner" }),
    }),
  retryApproval: (id: string, version: number) =>
    requestJson<{ approval: ApprovalItem }>(`/api/approvals/${id}/retry`, {
      method: "POST",
      body: JSON.stringify({ version, by: "owner" }),
    }),
  subscribeRunEvents: async (
    runId: string,
    onEvent: (event: LumiRunEvent) => void,
    onError?: (err: unknown) => void,
  ): Promise<() => void> => {
    const base = await resolveBaseUrl();
    const es = new EventSource(`${base}/api/runs/${runId}/events`);
    const eventTypes = [
      "run_started",
      "text_delta",
      "thinking_delta",
      "tool_start",
      "tool_end",
      "approval_created",
      "steer_accepted",
      "usage_update",
      "run_done",
    ] as const;
    for (const type of eventTypes) {
      es.addEventListener(type, (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as LumiRunEvent;
          onEvent(parsed);
          if (parsed.type === "run_done") {
            es.close();
          }
        } catch (err) {
          onError?.(err);
        }
      });
    }
    es.onerror = (err) => {
      onError?.(err);
      es.close();
    };
    return () => es.close();
  },
};
