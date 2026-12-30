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
  private cloudMcpSupportCache = new Map<
    string,
    {
      siteOrigin: string;
      supported: boolean;
      checkedAt: number;
    }
  >();
  private cloudMcpCapsCache = new Map<
    string,
    {
      at: number;
      data: {
        cloudMcpSupported: boolean;
        hasMetaAds: boolean;
        hasTiktokAds: boolean;
        customSlugs: string[];
        customProxyWorkspaceId?: string;
      };
    }
  >();
  private workspaceKnowledgeCache = new Map<
    string,
    {
      at: number;
      data: Array<{
        filename: string;
        area: string;
        title: string;
        summary: string;
        content: string;
      }>;
    }
  >();
  private workspaceConnectionsCache = new Map<
    string,
    {
      at: number;
      data: Array<{
        connectionId: string;
        platform: string;
        username: string;
        displayName: string;
        disabled?: boolean;
      }>;
    }
  >();

  setSession(siteOrigin: string, cookieHeader: string): void {
    this.siteOrigin = siteOrigin.replace(/\/$/, "");
    this.cookieHeader = cookieHeader.trim() || null;
    this.syncError = null;
    this.cloudMcpSupportCache.clear();
    this.cloudMcpCapsCache.clear();
    this.workspaceKnowledgeCache.clear();
    this.workspaceConnectionsCache.clear();
  }

  clearSession(): void {
    this.cookieHeader = null;
    this.user = null;
    this.workspaces = [];
    this.connections = [];
    this.syncedAt = null;
    this.syncError = null;
    this.cloudMcpSupportCache.clear();
    this.cloudMcpCapsCache.clear();
    this.workspaceKnowledgeCache.clear();
    this.workspaceConnectionsCache.clear();
  }

  isSignedIn(): boolean {
    return Boolean(this.cookieHeader && this.user);
  }

  /** 为云端代理选择有效的云端工作区 ID（本机独占工作区自动回落到租户首个云端空间）。 */
  resolveCloudWorkspaceIdForProxy(workspaceId: string): string | null {
    if (!this.isSignedIn()) return null;
    if (this.workspaces.some((w) => w.id === workspaceId)) return workspaceId;
    return this.workspaces[0]?.id ?? null;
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
        if (
          low === "mcp-session-id" ||
          low === "last-event-id" ||
          low === "accept" ||
          low === "mcp-protocol-version" ||
          low === "anthropic-version" ||
          low === "anthropic-beta" ||
          low === "x-session-id"
        ) {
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

  /**
   * 零缓冲流式透传（专供 Streamable HTTP MCP：`text/event-stream` 与 `application/json` 共存）。
   * 绝不调用 `arrayBuffer()` 阻塞长连接 SSE，避免 `agy acp` / `claude` / `codex` 握手 `session/new` 死锁 60s。
   */
  async proxyStream(input: {
    method: string;
    apiPath: string;
    queryString?: string;
    body?: ArrayBuffer | null;
    contentType?: string | null;
    extraHeaders?: Record<string, string>;
    signal?: AbortSignal;
    connectTimeoutMs?: number;
  }): Promise<{
    status: number;
    contentType: string;
    bodyStream: ReadableStream<Uint8Array> | null;
    mcpSessionId?: string | null;
  }> {
    if (!this.cookieHeader) {
      const errBytes = new TextEncoder().encode(JSON.stringify({ error: "请先登录 Lumi 账号" }));
      return {
        status: 401,
        contentType: "application/json; charset=utf-8",
        bodyStream: new ReadableStream({
          start(controller) {
            controller.enqueue(errBytes);
            controller.close();
          },
        }),
      };
    }

    const cleanPath = input.apiPath.replace(/^\/+/, "");
    if (!cleanPath || cleanPath.includes("..")) {
      const errBytes = new TextEncoder().encode(JSON.stringify({ error: "非法请求路径" }));
      return {
        status: 400,
        contentType: "application/json; charset=utf-8",
        bodyStream: new ReadableStream({
          start(controller) {
            controller.enqueue(errBytes);
            controller.close();
          },
        }),
      };
    }

    const headers: Record<string, string> = {
      cookie: this.cookieHeader,
      origin: this.siteOrigin,
      accept: input.extraHeaders?.accept ?? "application/json, text/event-stream",
    };
    if (input.contentType) {
      headers["content-type"] = input.contentType;
    }
    if (input.extraHeaders) {
      for (const [k, v] of Object.entries(input.extraHeaders)) {
        const low = k.toLowerCase();
        if (
          low === "mcp-session-id" ||
          low === "last-event-id" ||
          low === "accept" ||
          low === "mcp-protocol-version" ||
          low === "anthropic-version" ||
          low === "anthropic-beta" ||
          low === "x-session-id"
        ) {
          headers[low] = v;
        }
      }
    }

    const method = input.method.toUpperCase();
    const hasBody =
      method !== "GET" && method !== "HEAD" && input.body && input.body.byteLength > 0;
    const qs = input.queryString ?? "";
    const targetUrl = `${this.siteOrigin}/api/${cleanPath}${qs}`;

    const connectAbort = new AbortController();
    const connectTimer = setTimeout(
      () => connectAbort.abort(new Error("云端代理上游响应超时")),
      input.connectTimeoutMs ?? 25_000,
    );
    const onClientAbort = () => connectAbort.abort(input.signal?.reason);
    input.signal?.addEventListener("abort", onClientAbort, { once: true });

    try {
      const upstream = await fetch(targetUrl, {
        method,
        headers,
        body: hasBody ? input.body : undefined,
        signal: connectAbort.signal,
      });
      clearTimeout(connectTimer);
      if (upstream.status === 401) {
        this.syncError = "登录态已过期，请重新登录";
      }
      const contentType = upstream.headers.get("content-type") ?? "application/json; charset=utf-8";
      return {
        status: upstream.status,
        contentType,
        bodyStream: upstream.body,
        mcpSessionId: upstream.headers.get("mcp-session-id"),
      };
    } catch (err) {
      clearTimeout(connectTimer);
      input.signal?.removeEventListener("abort", onClientAbort);
      const msg = err instanceof Error ? err.message : String(err);
      const errBytes = new TextEncoder().encode(
        JSON.stringify({ error: `云端 MCP 请求失败：${msg}` }),
      );
      return {
        status: 502,
        contentType: "application/json; charset=utf-8",
        bodyStream: new ReadableStream({
          start(controller) {
            controller.enqueue(errBytes);
            controller.close();
          },
        }),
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

  async fetchWorkspaceKnowledge(
    wsId: string,
    opts?: { forceRefresh?: boolean },
  ): Promise<
    Array<{
      filename: string;
      area: string;
      title: string;
      summary: string;
      content: string;
    }>
  > {
    if (!this.cookieHeader || !wsId) return [];
    const cached = this.workspaceKnowledgeCache.get(wsId);
    if (!opts?.forceRefresh && cached && Date.now() - cached.at < 60_000) {
      return cached.data;
    }
    try {
      const res = await this.fetchJson(`/api/workspaces/${encodeURIComponent(wsId)}/knowledge`);
      if (!res.ok || typeof res.data !== "object" || res.data === null) return cached?.data ?? [];
      const docs = (res.data as { docs?: unknown[] }).docs;
      if (!Array.isArray(docs)) return [];
      const items = docs
        .filter((d): d is Record<string, unknown> => typeof d === "object" && d !== null)
        .map((d) => ({
          filename: String(d.filename ?? ""),
          area: String(d.area ?? "brand"),
          title: String(d.title ?? d.filename ?? ""),
          summary: String(d.summary ?? ""),
          content: String(d.content ?? ""),
        }))
        .filter((d) => Boolean(d.filename));
      this.workspaceKnowledgeCache.set(wsId, { at: Date.now(), data: items });
      return items;
    } catch {
      return cached?.data ?? [];
    }
  }

  async fetchWorkspaceConnections(
    wsId: string,
    opts?: { forceRefresh?: boolean },
  ): Promise<
    Array<{
      connectionId: string;
      platform: string;
      username: string;
      displayName: string;
      disabled?: boolean;
    }>
  > {
    if (!this.cookieHeader || !wsId) return [];
    const cached = this.workspaceConnectionsCache.get(wsId);
    if (!opts?.forceRefresh && cached && Date.now() - cached.at < 60_000) {
      return cached.data;
    }
    try {
      const res = await this.fetchJson(`/api/workspaces/${encodeURIComponent(wsId)}/connections`);
      if (!res.ok || typeof res.data !== "object" || res.data === null) return cached?.data ?? [];
      const list = (res.data as { connections?: unknown[] }).connections;
      if (!Array.isArray(list)) return [];
      const items = list
        .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
        .map((c) => ({
          connectionId: String(c.connectionId ?? c.id ?? ""),
          platform: String(c.platform ?? ""),
          username: String(c.username ?? c.handle ?? ""),
          displayName: String(c.alias ?? c.displayName ?? c.username ?? ""),
          disabled: Boolean(c.disabled),
        }))
        .filter((c) => Boolean(c.connectionId));
      this.workspaceConnectionsCache.set(wsId, { at: Date.now(), data: items });
      return items;
    } catch {
      return cached?.data ?? [];
    }
  }

  /**
   * 探测当前云端环境对指定工作区是否可用云端 MCP 代理（按 wsId 分别缓存，
   * 避免本机独占工作区返回 404 时污染其他真实云端工作区的缓存）。
   */
  async isCloudMcpSupported(wsId: string): Promise<boolean> {
    if (!this.cookieHeader || !wsId) return false;
    const now = Date.now();
    const cached = this.cloudMcpSupportCache.get(wsId);
    if (cached && cached.siteOrigin === this.siteOrigin && now - cached.checkedAt < 5 * 60_000) {
      return cached.supported;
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
      this.cloudMcpSupportCache.set(wsId, {
        siteOrigin: this.siteOrigin,
        supported,
        checkedAt: now,
      });
      return supported;
    } catch {
      this.cloudMcpSupportCache.set(wsId, {
        siteOrigin: this.siteOrigin,
        supported: false,
        checkedAt: now,
      });
      return false;
    }
  }

  async fetchWorkspaceCloudMcpCapabilities(wsId: string): Promise<{
    cloudMcpSupported: boolean;
    hasMetaAds: boolean;
    hasTiktokAds: boolean;
    customSlugs: string[];
    customProxyWorkspaceId?: string;
  }> {
    if (!this.cookieHeader || !wsId) {
      return { cloudMcpSupported: false, hasMetaAds: false, hasTiktokAds: false, customSlugs: [] };
    }
    const cachedCaps = this.cloudMcpCapsCache.get(wsId);
    if (cachedCaps && Date.now() - cachedCaps.at < 60_000) {
      return cachedCaps.data;
    }
    const cloudMcpSupported = await this.isCloudMcpSupported(wsId);
    // 若当前是仅本机工作区（云端无对应 wsId），仍允许复用租户首个云端空间挂载租户级自定义 MCP（如 LibTV）
    const fallbackCloudWsId = !cloudMcpSupported ? this.workspaces[0]?.id : undefined;
    const canMountTenantCustom =
      cloudMcpSupported ||
      (fallbackCloudWsId ? await this.isCloudMcpSupported(fallbackCloudWsId) : false);
    if (!cloudMcpSupported && !canMountTenantCustom) {
      return { cloudMcpSupported: false, hasMetaAds: false, hasTiktokAds: false, customSlugs: [] };
    }
    try {
      const [adsRes, mcpRes] = await Promise.all([
        cloudMcpSupported
          ? this.fetchJson(`/api/workspaces/${encodeURIComponent(wsId)}/ads/accounts`).catch(
              () => ({
                ok: false,
                status: 0,
                data: null,
              }),
            )
          : Promise.resolve({ ok: false, status: 0, data: null }),
        this.fetchJson("/api/tenant/mcp-servers").catch(() => ({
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
          platforms?: Record<string, { status?: string; accounts?: unknown[] }>;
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
        if (adsObj.platforms && typeof adsObj.platforms === "object") {
          for (const [k, v] of Object.entries(adsObj.platforms)) {
            if (!v || !Array.isArray(v.accounts) || v.accounts.length === 0) continue;
            const low = k.toLowerCase();
            if (low === "meta" || low === "facebook") hasMetaAds = true;
            if (low === "tiktok") hasTiktokAds = true;
          }
        }
      }

      const customSlugs: string[] = [];
      if (mcpRes.ok && typeof mcpRes.data === "object" && mcpRes.data !== null) {
        const mcpObj = mcpRes.data as { items?: unknown[]; servers?: unknown[] };
        const servers = mcpObj.items ?? mcpObj.servers ?? [];
        if (Array.isArray(servers)) {
          for (const item of servers) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            if (rec.enabled === false) continue;
            if (rec.authType === "oauth" && rec.oauthStatus && rec.oauthStatus !== "connected") {
              continue;
            }
            const slug = typeof rec.slug === "string" ? rec.slug.trim() : "";
            if (/^[a-z0-9_-]{1,64}$/.test(slug) && !customSlugs.includes(slug)) {
              customSlugs.push(slug);
            }
          }
        }
      }

      const result = {
        cloudMcpSupported,
        hasMetaAds,
        hasTiktokAds,
        customSlugs,
        ...(fallbackCloudWsId ? { customProxyWorkspaceId: fallbackCloudWsId } : {}),
      };
      this.cloudMcpCapsCache.set(wsId, { at: Date.now(), data: result });
      return result;
    } catch {
      return {
        cloudMcpSupported,
        hasMetaAds: false,
        hasTiktokAds: false,
        customSlugs: [],
        ...(fallbackCloudWsId ? { customProxyWorkspaceId: fallbackCloudWsId } : {}),
      };
    }
  }

  /** 拉取当前工作区可见的租户自定义已启用技能（含正文，用于 /skill 斜杠调用）。 */
  async fetchWorkspaceCustomSkills(wsId: string): Promise<
    Array<{
      slug: string;
      title: string;
      description: string;
      body: string;
      enabled: boolean;
    }>
  > {
    if (!this.cookieHeader || !wsId) return [];
    try {
      const res = await this.fetchJson(`/api/workspaces/${encodeURIComponent(wsId)}/skills`);
      if (!res.ok || typeof res.data !== "object" || res.data === null) return [];
      const custom = (res.data as { custom?: unknown[] }).custom;
      if (!Array.isArray(custom)) return [];
      return custom
        .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null)
        .map((s) => ({
          slug: String(s.slug ?? "").trim(),
          title: String(s.title ?? s.slug ?? "").trim(),
          description: String(s.description ?? "").trim(),
          body: String(s.body ?? ""),
          enabled: s.enabled !== false,
        }))
        .filter((s) => Boolean(s.slug) && s.enabled);
    } catch {
      return [];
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
