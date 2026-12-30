export interface LumiCloudUser {
  userId: string;
  email: string;
  tenantId: string;
  tenantName: string;
  role: string;
}

export interface LumiCloudWorkspace {
  id: string;
  name: string;
}

export interface LumiCloudConnection {
  id: string;
  platform: string;
  username: string;
  displayName: string;
  status: "active" | "expired" | "error";
}

export interface LumiCloudAccountSnapshot {
  signedIn: boolean;
  siteOrigin: string;
  user: LumiCloudUser | null;
  workspaces: LumiCloudWorkspace[];
  connections: LumiCloudConnection[];
  syncedAt: number | null;
  syncError: string | null;
}

/**
 * 内存级 Lumi 云端登录态与同步快照（Cookie 仅存内存，重启由 Electron safeStorage 恢复）。
 */
export class LumiCloudAccountStore {
  private siteOrigin = "https://www.solomcn.com";
  private cookieHeader: string | null = null;
  private user: LumiCloudUser | null = null;
  private workspaces: LumiCloudWorkspace[] = [];
  private connections: LumiCloudConnection[] = [];
  private syncedAt: number | null = null;
  private syncError: string | null = null;
  private cloudMcpSupportCache: {
    siteOrigin: string;
    supported: boolean;
    checkedAt: number;
  } | null = null;

  setSession(siteOrigin: string, cookieHeader: string): void {
    this.siteOrigin = siteOrigin.replace(/\/$/, "");
    this.cookieHeader = cookieHeader.trim() || null;
    this.syncError = null;
    this.cloudMcpSupportCache = null;
  }

  clearSession(): void {
    this.cookieHeader = null;
    this.user = null;
    this.workspaces = [];
    this.connections = [];
    this.syncedAt = null;
    this.syncError = null;
    this.cloudMcpSupportCache = null;
  }

  isSignedIn(): boolean {
    return Boolean(this.cookieHeader && this.user);
  }

  getSnapshot(): LumiCloudAccountSnapshot {
    return {
      signedIn: Boolean(this.cookieHeader && this.user),
      siteOrigin: this.siteOrigin,
      user: this.user,
      workspaces: this.workspaces,
      connections: this.connections,
      syncedAt: this.syncedAt,
      syncError: this.syncError,
    };
  }

  /** 透传已认证请求到 Lumi 云端控制面 `/api/*`（Cookie 仅存于本机内存，绝不回传前端或 Agent）。 */
  async proxyRequest(input: {
    method: string;
    apiPath: string;
    queryString?: string;
    body?: ArrayBuffer | null;
    contentType?: string | null;
    extraHeaders?: Record<string, string>;
  }): Promise<{
    status: number;
    contentType: string;
    body: ArrayBuffer;
    mcpSessionId?: string | null;
  }> {
    if (!this.cookieHeader) {
      const errBytes = new TextEncoder().encode(JSON.stringify({ error: "请先登录 Lumi 账号" }));
      return {
        status: 401,
        contentType: "application/json; charset=utf-8",
        body: errBytes.buffer,
      };
    }

    const cleanPath = input.apiPath.replace(/^\/+/, "");
    if (!cleanPath || cleanPath.includes("..")) {
      const errBytes = new TextEncoder().encode(JSON.stringify({ error: "非法请求路径" }));
      return {
        status: 400,
        contentType: "application/json; charset=utf-8",
        body: errBytes.buffer,
      };
    }

    const headers: Record<string, string> = {
      cookie: this.cookieHeader,
      origin: this.siteOrigin,
      accept: input.extraHeaders?.accept ?? "application/json",
    };
    if (input.contentType) {
      headers["content-type"] = input.contentType;
    }
    if (input.extraHeaders) {
      for (const [k, v] of Object.entries(input.extraHeaders)) {
        const low = k.toLowerCase();
        if (low === "mcp-session-id" || low === "last-event-id" || low === "accept") {
          headers[low] = v;
        }
      }
    }

    const method = input.method.toUpperCase();
    const hasBody =
      method !== "GET" && method !== "HEAD" && input.body && input.body.byteLength > 0;
    const qs = input.queryString ?? "";
    const targetUrl = `${this.siteOrigin}/api/${cleanPath}${qs}`;

    try {
      const upstream = await fetch(targetUrl, {
        method,
        headers,
        body: hasBody ? input.body : undefined,
        signal: AbortSignal.timeout(120_000),
      });
      if (upstream.status === 401) {
        this.syncError = "登录态已过期，请重新登录";
      }
      const buf = await upstream.arrayBuffer();
      return {
        status: upstream.status,
        contentType: upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
        body: buf,
        mcpSessionId: upstream.headers.get("mcp-session-id"),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errBytes = new TextEncoder().encode(JSON.stringify({ error: `云端请求失败：${msg}` }));
      return {
        status: 502,
        contentType: "application/json; charset=utf-8",
        body: errBytes.buffer,
      };
    }
  }

  private async fetchJson(path: string): Promise<{ ok: boolean; status: number; data: unknown }> {
    if (!this.cookieHeader) {
      return { ok: false, status: 401, data: { error: "尚未登录" } };
    }
    const res = await fetch(`${this.siteOrigin}${path}`, {
      headers: {
        cookie: this.cookieHeader,
        accept: "application/json",
      },
    });
    const text = await res.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // 保留文本
    }
    return { ok: res.ok, status: res.status, data };
  }

  async fetchWorkspaceKnowledge(wsId: string): Promise<
    Array<{
      filename: string;
      area: string;
      title: string;
      summary: string;
      content: string;
    }>
  > {
    if (!this.cookieHeader || !wsId) return [];
    try {
      const res = await this.fetchJson(`/api/workspaces/${encodeURIComponent(wsId)}/knowledge`);
      if (!res.ok || typeof res.data !== "object" || res.data === null) return [];
      const docs = (res.data as { docs?: unknown[] }).docs;
      if (!Array.isArray(docs)) return [];
      return docs
        .filter((d): d is Record<string, unknown> => typeof d === "object" && d !== null)
        .map((d) => ({
          filename: String(d.filename ?? ""),
          area: String(d.area ?? "brand"),
          title: String(d.title ?? d.filename ?? ""),
          summary: String(d.summary ?? ""),
          content: String(d.content ?? ""),
        }))
        .filter((d) => Boolean(d.filename));
    } catch {
      return [];
    }
  }

  async fetchWorkspaceConnections(wsId: string): Promise<
    Array<{
      connectionId: string;
      platform: string;
      username: string;
      displayName: string;
      disabled?: boolean;
    }>
  > {
    if (!this.cookieHeader || !wsId) return [];
    try {
      const res = await this.fetchJson(`/api/workspaces/${encodeURIComponent(wsId)}/connections`);
      if (!res.ok || typeof res.data !== "object" || res.data === null) return [];
      const list = (res.data as { connections?: unknown[] }).connections;
      if (!Array.isArray(list)) return [];
      return list
        .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
        .map((c) => ({
          connectionId: String(c.connectionId ?? c.id ?? ""),
          platform: String(c.platform ?? ""),
          username: String(c.username ?? c.handle ?? ""),
          displayName: String(c.alias ?? c.displayName ?? c.username ?? ""),
          disabled: Boolean(c.disabled),
        }))
        .filter((c) => Boolean(c.connectionId));
    } catch {
      return [];
    }
  }

  /**
   * 探测当前云端环境是否已部署桌面端云端 MCP 代理（如 staging 已上线，线上主站发版前可能回 404/503）。
   * 未部署时自动跳过挂载云端 MCP，避免外部 CLI / ACP 初始化因 404 MCP 报错或卡死。
   */
  async isCloudMcpSupported(wsId: string): Promise<boolean> {
    if (!this.cookieHeader || !wsId) return false;
    const now = Date.now();
    if (
      this.cloudMcpSupportCache &&
      this.cloudMcpSupportCache.siteOrigin === this.siteOrigin &&
      now - this.cloudMcpSupportCache.checkedAt < 5 * 60_000
    ) {
      return this.cloudMcpSupportCache.supported;
    }
    try {
      const res = await fetch(
        `${this.siteOrigin}/api/workspaces/${encodeURIComponent(wsId)}/mcp/lumi`,
        {
          method: "POST",
          headers: {
            cookie: this.cookieHeader,
            origin: this.siteOrigin,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping", params: {} }),
          signal: AbortSignal.timeout(5_000),
        },
      );
      const supported = res.status !== 404 && res.status !== 405 && res.status !== 503;
      this.cloudMcpSupportCache = { siteOrigin: this.siteOrigin, supported, checkedAt: now };
      return supported;
    } catch {
      this.cloudMcpSupportCache = { siteOrigin: this.siteOrigin, supported: false, checkedAt: now };
      return false;
    }
  }

  async fetchWorkspaceCloudMcpCapabilities(wsId: string): Promise<{
    cloudMcpSupported: boolean;
    hasMetaAds: boolean;
    hasTiktokAds: boolean;
    customSlugs: string[];
  }> {
    if (!this.cookieHeader || !wsId) {
      return { cloudMcpSupported: false, hasMetaAds: false, hasTiktokAds: false, customSlugs: [] };
    }
    const cloudMcpSupported = await this.isCloudMcpSupported(wsId);
    if (!cloudMcpSupported) {
      return { cloudMcpSupported: false, hasMetaAds: false, hasTiktokAds: false, customSlugs: [] };
    }
    try {
      const [adsRes, mcpRes] = await Promise.all([
        this.fetchJson(`/api/workspaces/${encodeURIComponent(wsId)}/ads/accounts`).catch(() => ({
          ok: false,
          status: 0,
          data: null,
        })),
        this.fetchJson(`/api/workspaces/${encodeURIComponent(wsId)}/mcp-servers`).catch(() => ({
          ok: false,
          status: 0,
          data: null,
        })),
      ]);

      let hasMetaAds = false;
      let hasTiktokAds = false;
      if (adsRes.ok && typeof adsRes.data === "object" && adsRes.data !== null) {
        const adsObj = adsRes.data as {
          bound?: unknown[];
          adAccounts?: unknown[];
          accounts?: unknown[];
        };
        const list = adsObj.bound ?? adsObj.adAccounts ?? adsObj.accounts ?? [];
        if (Array.isArray(list)) {
          for (const item of list) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            if (rec.disabled) continue;
            const plat = String(rec.platform ?? "").toLowerCase();
            if (plat === "meta" || plat === "facebook") hasMetaAds = true;
            if (plat === "tiktok") hasTiktokAds = true;
          }
        }
      }

      const customSlugs: string[] = [];
      if (mcpRes.ok && typeof mcpRes.data === "object" && mcpRes.data !== null) {
        const servers = (mcpRes.data as { servers?: unknown[] }).servers ?? [];
        if (Array.isArray(servers)) {
          for (const item of servers) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            if (rec.enabled === false) continue;
            const slug = typeof rec.slug === "string" ? rec.slug.trim() : "";
            if (/^[a-z0-9_-]{1,64}$/.test(slug)) customSlugs.push(slug);
          }
        }
      }

      return { cloudMcpSupported: true, hasMetaAds, hasTiktokAds, customSlugs };
    } catch {
      return { cloudMcpSupported: true, hasMetaAds: false, hasTiktokAds: false, customSlugs: [] };
    }
  }

  /** 向 Lumi 服务端实时同步当前登录用户、云端工作区与已授权社媒账号。 */
  async sync(): Promise<LumiCloudAccountSnapshot> {
    if (!this.cookieHeader) {
      this.clearSession();
      return this.getSnapshot();
    }

    try {
      const meRes = await this.fetchJson("/api/me");
      if (!meRes.ok || typeof meRes.data !== "object" || meRes.data === null) {
        if (meRes.status === 401) {
          this.clearSession();
          this.syncError = "Lumi 登录已过期，请重新使用 Google 登录";
          return this.getSnapshot();
        }
        this.syncError = `同步账号信息失败 (${meRes.status})`;
        return this.getSnapshot();
      }

      const me = meRes.data as Record<string, unknown>;
      const userObj = (me.user ?? me) as Record<string, unknown>;
      const tenantObj = (me.tenant ?? {}) as Record<string, unknown>;

      this.user = {
        userId: String(userObj.id ?? me.userId ?? ""),
        email: String(userObj.email ?? me.email ?? ""),
        tenantId: String(tenantObj.id ?? me.tenantId ?? ""),
        tenantName: String(tenantObj.name ?? me.tenantName ?? "我的 Lumi 团队"),
        role: String(me.role ?? userObj.role ?? "owner"),
      };

      const [wsRes, connRes] = await Promise.all([
        this.fetchJson("/api/workspaces").catch(() => ({ ok: false, status: 0, data: null })),
        this.fetchJson("/api/connections").catch(() => ({ ok: false, status: 0, data: null })),
      ]);

      if (wsRes.ok && typeof wsRes.data === "object" && wsRes.data !== null) {
        const rawList =
          (wsRes.data as { workspaces?: unknown[]; data?: unknown[] }).workspaces ??
          (wsRes.data as { data?: unknown[] }).data ??
          [];
        this.workspaces = Array.isArray(rawList)
          ? rawList
              .filter((w): w is Record<string, unknown> => typeof w === "object" && w !== null)
              .map((w) => ({
                id: String(w.id ?? ""),
                name: String(w.name ?? "未命名工作区"),
              }))
              .filter((w) => Boolean(w.id))
          : [];
      }

      if (connRes.ok && typeof connRes.data === "object" && connRes.data !== null) {
        const rawList =
          (connRes.data as { data?: unknown[]; connections?: unknown[] }).data ??
          (connRes.data as { connections?: unknown[] }).connections ??
          [];
        this.connections = Array.isArray(rawList)
          ? rawList
              .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
              .map((c): LumiCloudConnection => {
                const status: LumiCloudConnection["status"] =
                  c.status === "expired" ? "expired" : c.status === "error" ? "error" : "active";
                return {
                  id: String(c.connectionId ?? c.id ?? ""),
                  platform: String(c.platform ?? "unknown").toLowerCase(),
                  username: String(c.username ?? c.handle ?? c.accountName ?? ""),
                  displayName: String(
                    c.displayName ?? c.accountName ?? c.username ?? c.name ?? "社媒账号",
                  ),
                  status,
                };
              })
              .filter((c) => Boolean(c.id))
          : [];
      }

      this.syncedAt = Date.now();
      this.syncError = null;
      return this.getSnapshot();
    } catch (err) {
      this.syncError = err instanceof Error ? err.message : String(err);
      return this.getSnapshot();
    }
  }
}
