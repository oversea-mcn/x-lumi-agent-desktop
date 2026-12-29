export interface LumiPathAccount {
  id: string;
  platform: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
  status: "active" | "expired" | "error";
  followersCount?: number;
}

export interface LumiPathComment {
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

export interface LumiPathClientOptions {
  baseUrl?: string;
  getToken: () => string | undefined;
}

/**
 * 桌面端直连 LumiPath 开放 API 客户端（不伪造假数据；未配置连接凭证时诚实返回未连接）。
 */
export class LumiPathClient {
  private readonly baseUrl: string;
  private readonly getToken: () => string | undefined;

  constructor(options: LumiPathClientOptions) {
    this.baseUrl = (
      options.baseUrl ??
      process.env.LUMIPATH_API_BASE_URL ??
      "https://app.lumipath.cn"
    ).replace(/\/$/, "");
    this.getToken = options.getToken;
  }

  isConfigured(): boolean {
    return Boolean(this.getToken());
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const token = this.getToken();
    if (!token) {
      throw new Error("尚未连接 LumiPath 社媒发布凭证，请先在左下角「设置」中填入连接凭证");
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // 保留文本
    }
    if (!res.ok) {
      const msg =
        typeof parsed === "object" && parsed !== null && "error" in parsed
          ? String((parsed as { error?: unknown }).error)
          : `社媒接口请求失败 (${res.status})`;
      throw new Error(msg);
    }
    return parsed as T;
  }

  async listAccounts(): Promise<LumiPathAccount[]> {
    const data = await this.request<{ accounts?: unknown[]; data?: unknown[] }>("/api/v1/accounts");
    const list = Array.isArray(data.accounts)
      ? data.accounts
      : Array.isArray(data.data)
        ? data.data
        : [];
    return list.map((raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      return {
        id: String(r.id ?? r._id ?? ""),
        platform: String(r.platform ?? "unknown").toLowerCase(),
        username: String(r.username ?? r.handle ?? r.name ?? ""),
        displayName: String(r.displayName ?? r.name ?? r.username ?? "未命名账号"),
        avatarUrl: typeof r.avatarUrl === "string" ? r.avatarUrl : undefined,
        status: r.status === "expired" || r.status === "error" ? r.status : "active",
        followersCount: typeof r.followersCount === "number" ? r.followersCount : undefined,
      };
    });
  }

  async listComments(accountId?: string): Promise<LumiPathComment[]> {
    const qs = accountId ? `?accountId=${encodeURIComponent(accountId)}` : "";
    const data = await this.request<{ comments?: unknown[]; data?: unknown[] }>(
      `/api/v1/comments${qs}`,
    );
    const list = Array.isArray(data.comments)
      ? data.comments
      : Array.isArray(data.data)
        ? data.data
        : [];
    return list.map((raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      return {
        id: String(r.id ?? r._id ?? ""),
        accountId: String(r.accountId ?? ""),
        platform: String(r.platform ?? "unknown").toLowerCase(),
        postId: String(r.postId ?? ""),
        postTitle: typeof r.postTitle === "string" ? r.postTitle : undefined,
        authorName: String(r.authorName ?? r.author ?? "用户"),
        text: String(r.text ?? r.content ?? ""),
        createdAt: String(r.createdAt ?? new Date().toISOString()),
        replied: Boolean(r.replied),
      };
    });
  }

  async replyComment(input: {
    commentId: string;
    accountId: string;
    text: string;
    idempotencyKey: string;
  }): Promise<unknown> {
    return this.request(`/api/v1/comments/${encodeURIComponent(input.commentId)}/reply`, {
      method: "POST",
      headers: { "idempotency-key": input.idempotencyKey },
      body: JSON.stringify({
        accountId: input.accountId,
        text: input.text,
      }),
    });
  }
}
