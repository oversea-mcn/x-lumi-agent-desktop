/**
 * 控制面接口。浏览器只跟同源的 /api 说话:线上由 nginx 转给控制面 / 账号服务(deploy/ecs/nginx/),
 * 本地由 Vite 开发服务器转(vite.config.ts)。
 *
 * 身份:线上是账号服务发的登录 cookie(同源请求自动带上),这里什么都不用做。
 * 本地想跳过登录时,构建期设 VITE_LUMI_DEV_AUTH=1(控制面也要 LUMI_AUTH=dev):
 * 测试身份存在浏览器里,请求带 x-lumi-dev-* 头。
 */

import { resolveDaemonBaseUrl } from "../../lib/daemon.ts";
import type { Part } from "./sdk-messages";

let cachedDaemonBase = "http://127.0.0.1:18700";

async function cloudApiUrl(path: string): Promise<string> {
  const base = await resolveDaemonBaseUrl();
  cachedDaemonBase = base;
  const normalized = path.startsWith("/api/") ? path.slice(4) : path;
  return `${base}/api/cloud${normalized.startsWith("/") ? normalized : `/${normalized}`}`;
}

async function localDaemonApiUrl(path: string): Promise<string> {
  const base = await resolveDaemonBaseUrl();
  cachedDaemonBase = base;
  const normalized = path.startsWith("/api/") ? path.slice(4) : path;
  return `${base}/api${normalized.startsWith("/") ? normalized : `/${normalized}`}`;
}

async function localApi<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(await localDaemonApiUrl(path), {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw await errorOf(res);
  return (await res.json()) as T;
}

async function localApiMethod<T>(
  method: "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(await localDaemonApiUrl(path), {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw await errorOf(res);
  return (await res.json()) as T;
}

/** 本地开发鉴权(构建期定死);线上构建不设,开发身份的表单和请求头都不会出现。 */
export const DEV_AUTH = import.meta.env.VITE_LUMI_DEV_AUTH === "1";

export interface DevIdentity {
  tenantId: string;
  userId: string;
  role: "owner" | "admin" | "operator" | "viewer";
}

/** 发请求的身份:开发鉴权时是测试身份,正式登录时是 null(靠 cookie)。 */
export type Caller = DevIdentity | null;

/** 当前登录的人(控制面 /api/me)。 */
export interface Me {
  tenantId: string;
  userId: string;
  role: DevIdentity["role"];
  email?: string;
}

export type QuotaResetInterval = "daily" | "weekly" | "monthly" | null;

/** 当前租户的本月模型额度状态(控制面 /api/tenant/quota)。 */
export interface TenantQuota {
  configured: boolean;
  unlimited: boolean;
  exhausted: boolean;
  usagePct: number;
  limitReset: QuotaResetInterval;
  resetsAt: string | null;
}

export const tenantApi = {
  getQuota(id: Caller, opts?: { refresh?: boolean }): Promise<TenantQuota> {
    const query = opts?.refresh ? "?refresh=1" : "";
    return api<TenantQuota>(id, `/tenant/quota${query}`);
  },
};

const IDENTITY_KEY = "lumi.devIdentity";

export function loadIdentity(): DevIdentity | null {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<DevIdentity>) : null;
    if (!v?.tenantId) return null;
    return { tenantId: v.tenantId, userId: v.userId || "dev", role: v.role ?? "owner" };
  } catch {
    return null;
  }
}

export function saveIdentity(id: DevIdentity | null): void {
  try {
    if (id) localStorage.setItem(IDENTITY_KEY, JSON.stringify(id));
    else localStorage.removeItem(IDENTITY_KEY);
  } catch {
    /* 存不下就只在这一页有效 */
  }
}

function headers(id: Caller, extra?: HeadersInit): Headers {
  const h = new Headers(extra);
  if (!id) return h;
  h.set("x-lumi-dev-tenant", id.tenantId);
  h.set("x-lumi-dev-user", id.userId);
  h.set("x-lumi-dev-role", id.role);
  return h;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function errorOf(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as {
    error?: unknown;
    code?: unknown;
  } | null;
  const msg = typeof body?.error === "string" ? body.error : `请求没成功(${res.status})`;
  const code = typeof body?.code === "string" ? body.code : undefined;
  return new ApiError(res.status, msg, code);
}

export async function api<T>(
  id: Caller,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(await cloudApiUrl(path), {
    method: body === undefined ? "GET" : "POST",
    headers: headers(id, body === undefined ? undefined : { "content-type": "application/json" }),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw await errorOf(res);
  return (await res.json()) as T;
}

async function apiMethod<T>(
  id: Caller,
  method: "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(await cloudApiUrl(path), {
    method,
    headers: headers(id, body === undefined ? undefined : { "content-type": "application/json" }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw await errorOf(res);
  return (await res.json()) as T;
}

/** 账号服务下发的登录配置。 */
export interface AuthConfig {
  googleEnabled: boolean;
}

export interface TenantOption {
  tenantId: string;
  tenantName: string;
  role: Me["role"];
}

export type InvitableRole = "admin" | "operator" | "viewer";

export interface TenantMember {
  userId: string;
  email: string;
  displayName: string | null;
  role: Me["role"];
  createdAt: string;
  isSelf: boolean;
}

export interface TenantMembersPayload {
  tenantId: string;
  tenantName: string;
  members: TenantMember[];
}

/** 账号服务:登录配置、邮箱验证码登录/注册、Google 登录、多租户选择/切换、退出。成功后登录态在 cookie 里。 */
export const authApi = {
  googleStartUrl: "/api/auth/google/start",
  config() {
    return api<AuthConfig>(null, "/auth/config");
  },
  sendEmailCode(email: string) {
    return api<{ ok: true; mode: "login" | "signup"; devCode?: string }>(
      null,
      "/auth/email/send-code",
      { email },
    );
  },
  verifyEmailCode(email: string, code: string) {
    return api<{
      tenantId: string;
      requireTenantSelect?: boolean;
      tenants?: TenantOption[];
    }>(null, "/auth/email/verify", { email, code });
  },
  listTenants() {
    return api<{ currentTenantId: string; tenants: TenantOption[] }>(null, "/auth/tenants");
  },
  switchTenant(tenantId: string) {
    return api<{ ok: true; tenantId: string }>(null, "/auth/switch-tenant", { tenantId });
  },
  sendCode(kind: "signup" | "login", email: string) {
    return api<{ ok: true; devCode?: string }>(null, `/auth/${kind}/send-code`, { email });
  },
  verify(kind: "signup" | "login", email: string, code: string) {
    return api<{
      tenantId: string;
      requireTenantSelect?: boolean;
      tenants?: TenantOption[];
    }>(null, `/auth/${kind}/verify`, { email, code });
  },
  logout() {
    return api<{ ok: true }>(null, "/auth/logout", {});
  },
};

/** 租户团队成员与邀请管理(控制面 RBAC 前置校验)。 */
export const membersApi = {
  list(id: Caller) {
    return api<TenantMembersPayload>(id, "/tenant/members");
  },
  invite(id: Caller, body: { email: string; role: InvitableRole }) {
    return api<{ member: TenantMember }>(id, "/tenant/members", body);
  },
  updateRole(id: Caller, userId: string, role: InvitableRole) {
    return apiMethod<{ member: TenantMember }>(
      id,
      "PATCH",
      `/tenant/members/${encodeURIComponent(userId)}`,
      { role },
    );
  },
  remove(id: Caller, userId: string) {
    return apiMethod<{ ok: true }>(id, "DELETE", `/tenant/members/${encodeURIComponent(userId)}`);
  },
};

export interface SocialConnection {
  connectionId: string;
  platform: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string;
  status?: string;
  profileUrl?: string;
  alias?: string | null;
  language?: string | null;
  timezone?: string | null;
  disabled?: boolean;
  followers?: number | null;
}

export interface SocialLinkSessionStart {
  linkId: string;
  url: string;
  expiresAt: string;
}

export interface SocialLinkSessionStatus {
  status: "pending" | "opened" | "completed" | "failed";
  error: string | null;
  platform: string;
  connectionIds?: string[];
}

export interface WorkspaceConnectionsPayload {
  connections: SocialConnection[];
  pool: SocialConnection[];
}

export const connectionsApi = {
  async list(id: Caller): Promise<SocialConnection[]> {
    const res = await api<{ success?: boolean; data?: SocialConnection[] }>(id, "/connections");
    return Array.isArray(res.data) ? res.data : [];
  },
  async listForWorkspace(id: Caller, workspaceId: string): Promise<WorkspaceConnectionsPayload> {
    const res = await api<WorkspaceConnectionsPayload>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/connections`,
    );
    return {
      connections: Array.isArray(res.connections) ? res.connections : [],
      pool: Array.isArray(res.pool) ? res.pool : [],
    };
  },
  bindToWorkspace(
    id: Caller,
    workspaceId: string,
    connectionIds: string[],
  ): Promise<{ ok: true; boundIds: string[] }> {
    return api<{ ok: true; boundIds: string[] }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/connections`,
      { connectionIds },
    );
  },
  syncPlatformInWorkspace(
    id: Caller,
    workspaceId: string,
    platform: string,
    connectionIds: string[],
  ): Promise<{ ok: true; connectionIds: string[] }> {
    return apiMethod<{ ok: true; connectionIds: string[] }>(
      id,
      "PUT",
      `/workspaces/${encodeURIComponent(workspaceId)}/connections/platform/${encodeURIComponent(platform)}`,
      { connectionIds },
    );
  },
  unbindFromWorkspace(
    id: Caller,
    workspaceId: string,
    connectionId: string,
  ): Promise<{ ok: true }> {
    return apiMethod<{ ok: true }>(
      id,
      "DELETE",
      `/workspaces/${encodeURIComponent(workspaceId)}/connections/${encodeURIComponent(connectionId)}`,
    );
  },
  async fetchProfiles(
    id: Caller,
    workspaceId: string,
  ): Promise<Record<string, { followers: number | null }>> {
    const res = await api<{ profiles?: Record<string, { followers: number | null }> }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/connections/profiles`,
    );
    return res.profiles && typeof res.profiles === "object" ? res.profiles : {};
  },
  updateInWorkspace(
    id: Caller,
    workspaceId: string,
    connectionId: string,
    patch: {
      alias?: string | null;
      language?: string | null;
      timezone?: string | null;
      disabled?: boolean;
    },
  ): Promise<{ ok: true }> {
    return apiMethod<{ ok: true }>(
      id,
      "PATCH",
      `/workspaces/${encodeURIComponent(workspaceId)}/connections/${encodeURIComponent(connectionId)}`,
      patch,
    );
  },
  transferWorkspace(
    id: Caller,
    workspaceId: string,
    connectionId: string,
    input: { targetWorkspaceId: string; mode: "copy" | "move" },
  ): Promise<{ ok: true }> {
    return api<{ ok: true }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/connections/${encodeURIComponent(connectionId)}/transfer`,
      input,
    );
  },
  async platforms(id: Caller): Promise<string[]> {
    const res = await api<{ success?: boolean; data?: { platforms?: string[] } }>(
      id,
      "/connections/link/platforms",
    );
    return Array.isArray(res.data?.platforms) ? res.data.platforms : [];
  },
  async startLink(id: Caller, platform: string): Promise<SocialLinkSessionStart> {
    const res = await api<{ success?: boolean; data?: SocialLinkSessionStart }>(
      id,
      "/connections/link/start",
      { platform },
    );
    if (!res.data?.linkId || !res.data?.url) {
      throw new Error("没拿到授权地址,稍后再试");
    }
    return res.data;
  },
  async linkStatus(id: Caller, linkId: string): Promise<SocialLinkSessionStatus> {
    const res = await api<{ success?: boolean; data?: SocialLinkSessionStatus }>(
      id,
      `/connections/link/${encodeURIComponent(linkId)}`,
    );
    if (!res.data?.status) {
      throw new Error("没读到授权进度");
    }
    return res.data;
  },
};

export type AdPlatform = "meta" | "tiktok";

export interface AdAccountItem {
  platform: AdPlatform;
  id: string;
  name: string;
  currency?: string;
  accountStatus?: string;
  businessId?: string;
  businessName?: string;
  isAdsMcpEnabled?: boolean | null;
  adsMcpDisabledReason?: string;
  hasPaymentMethod?: boolean | null;
  alias?: string | null;
  disabled?: boolean;
}

export interface AdPlatformStatus {
  platform: AdPlatform;
  status: "connected" | "disconnected" | "reauth_required" | "error";
  expiresAt?: string;
  userName?: string;
  error?: string;
  accounts: AdAccountItem[];
}

export interface TenantAdAccountsResult {
  platforms: {
    meta: AdPlatformStatus;
    tiktok: AdPlatformStatus;
  };
  accounts: AdAccountItem[];
}

export interface WorkspaceAdAccountsResult extends TenantAdAccountsResult {
  pool: AdAccountItem[];
}

export type AdDateRange = "7d" | "30d" | "all";
export type AdBudgetMode = "daily" | "lifetime" | "campaign";
export type AdCampaignObjective =
  | "SALES"
  | "LEADS"
  | "TRAFFIC"
  | "AWARENESS"
  | "ENGAGEMENT"
  | "APP_PROMOTION";

export interface BoundAdAccountTarget {
  platform: AdPlatform;
  accountId: string;
  accountName: string;
  currency?: string;
}

export type AdAccountPauseReason = "spend_cap_reached" | "account_inactive";
export type AdDeliveryPauseReason =
  | AdAccountPauseReason
  | "parent_paused"
  | "pending_review"
  | "disapproved";

export interface AdAccountIssue {
  platform: AdPlatform;
  accountId: string;
  accountName: string;
  reason: AdAccountPauseReason;
  message: string;
}

export interface AdSetItem {
  id: string;
  platform: AdPlatform;
  accountId: string;
  accountName: string;
  currency: string;
  name: string;
  enabled: boolean;
  rawStatus: string;
  deliveryPauseReason?: AdDeliveryPauseReason;
  dailyBudget: number;
  budgetMode?: AdBudgetMode;
  lifetimeBudget?: number;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number;
  orders: number;
  roas: number;
  cpa: number;
  flag?: string;
}

export interface AdPlatformHealth {
  platform: AdPlatform;
  status: "connected" | "disconnected" | "reauth_required" | "error";
  error?: string;
}

export interface WorkspaceAdSetsResult {
  platforms: {
    meta: AdPlatformHealth;
    tiktok: AdPlatformHealth;
  };
  adsets: AdSetItem[];
  accountIssues?: AdAccountIssue[];
  boundAccounts?: BoundAdAccountTarget[];
  boundAccountCount: number;
}

export interface AdItem {
  id: string;
  platform: AdPlatform;
  accountId: string;
  accountName: string;
  currency: string;
  name: string;
  adsetId: string;
  adsetName: string;
  campaignId: string;
  campaignName: string;
  objective: string;
  enabled: boolean;
  rawStatus: string;
  deliveryPauseReason?: AdDeliveryPauseReason;
  dailyBudget: number;
  budgetMode?: AdBudgetMode;
  lifetimeBudget?: number;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number;
  orders: number;
  roas: number;
  cpa: number;
  flag?: string;
}

export interface WorkspaceAdsResult {
  platforms: {
    meta: AdPlatformHealth;
    tiktok: AdPlatformHealth;
  };
  ads: AdItem[];
  accountIssues?: AdAccountIssue[];
  boundAccounts?: BoundAdAccountTarget[];
  boundAccountCount: number;
}

export interface AdDailySpendPoint {
  date: string;
  day: string;
  spend: number;
}

export interface WorkspaceAdDailySpendResult {
  platforms: {
    meta: AdPlatformHealth;
    tiktok: AdPlatformHealth;
  };
  daily: AdDailySpendPoint[];
  currencies: string[];
  isMultiCurrency: boolean;
  partialError?: boolean;
  boundAccountCount: number;
}

export type AdCampaignBudgetMode = "daily" | "lifetime" | "adset";

export interface AdCampaignItem {
  id: string;
  platform: AdPlatform;
  accountId: string;
  accountName: string;
  currency: string;
  name: string;
  objective: string;
  enabled: boolean;
  rawStatus: string;
  deliveryPauseReason?: AdDeliveryPauseReason;
  budgetMode: AdCampaignBudgetMode;
  dailyBudget: number;
  lifetimeBudget?: number;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number;
  orders: number;
  roas: number;
}

export interface WorkspaceAdCampaignsResult {
  platforms: {
    meta: AdPlatformHealth;
    tiktok: AdPlatformHealth;
  };
  campaigns: AdCampaignItem[];
  accountIssues?: AdAccountIssue[];
  boundAccounts?: BoundAdAccountTarget[];
  boundAccountCount: number;
}

export interface PauseFlaggedItemResult {
  platform: AdPlatform;
  accountId: string;
  adsetId: string;
  ok: boolean;
  error?: string;
}

export const adsApi = {
  accounts(id: Caller): Promise<TenantAdAccountsResult> {
    return api<TenantAdAccountsResult>(id, "/ads/accounts");
  },
  async listForWorkspace(id: Caller, workspaceId: string): Promise<WorkspaceAdAccountsResult> {
    const res = await api<WorkspaceAdAccountsResult>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/accounts`,
    );
    return {
      platforms: res.platforms,
      accounts: Array.isArray(res.accounts) ? res.accounts : [],
      pool: Array.isArray(res.pool) ? res.pool : [],
    };
  },
  syncPlatformInWorkspace(
    id: Caller,
    workspaceId: string,
    platform: AdPlatform,
    adAccountIds: string[],
  ): Promise<{ ok: true; adAccountIds: string[] }> {
    return apiMethod<{ ok: true; adAccountIds: string[] }>(
      id,
      "PUT",
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/accounts/platform/${encodeURIComponent(platform)}`,
      { adAccountIds },
    );
  },
  updateInWorkspace(
    id: Caller,
    workspaceId: string,
    platform: AdPlatform,
    adAccountId: string,
    patch: { alias?: string | null; disabled?: boolean },
  ): Promise<{ ok: true }> {
    return apiMethod<{ ok: true }>(
      id,
      "PATCH",
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/accounts/${encodeURIComponent(platform)}/${encodeURIComponent(adAccountId)}`,
      patch,
    );
  },
  transferWorkspace(
    id: Caller,
    workspaceId: string,
    platform: AdPlatform,
    adAccountId: string,
    input: { targetWorkspaceId: string; mode: "copy" | "move" },
  ): Promise<{ ok: true }> {
    return api<{ ok: true }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/accounts/${encodeURIComponent(platform)}/${encodeURIComponent(adAccountId)}/transfer`,
      input,
    );
  },
  unbindFromWorkspace(
    id: Caller,
    workspaceId: string,
    platform: AdPlatform,
    adAccountId: string,
  ): Promise<{ ok: true }> {
    return apiMethod<{ ok: true }>(
      id,
      "DELETE",
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/accounts/${encodeURIComponent(platform)}/${encodeURIComponent(adAccountId)}`,
    );
  },
  async startLink(id: Caller, platform: AdPlatform): Promise<SocialLinkSessionStart> {
    const res = await api<{ success?: boolean; data?: SocialLinkSessionStart }>(
      id,
      "/ads/link/start",
      { platform },
    );
    if (!res.data?.linkId || !res.data?.url) {
      throw new Error("没拿到授权地址，稍后再试");
    }
    return res.data;
  },
  async linkStatus(id: Caller, linkId: string): Promise<SocialLinkSessionStatus> {
    const res = await api<{ success?: boolean; data?: SocialLinkSessionStatus }>(
      id,
      `/ads/link/${encodeURIComponent(linkId)}`,
    );
    if (!res.data?.status) {
      throw new Error("没读到授权进度");
    }
    return res.data;
  },
  async listAdSets(
    id: Caller,
    workspaceId: string,
    range: AdDateRange = "7d",
  ): Promise<WorkspaceAdSetsResult> {
    const qs = range !== "7d" ? `?range=${encodeURIComponent(range)}` : "";
    const res = await api<WorkspaceAdSetsResult>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/adsets${qs}`,
    );
    return {
      platforms: res.platforms,
      adsets: Array.isArray(res.adsets) ? res.adsets : [],
      boundAccounts: Array.isArray(res.boundAccounts) ? res.boundAccounts : [],
      boundAccountCount: typeof res.boundAccountCount === "number" ? res.boundAccountCount : 0,
    };
  },
  async listAds(
    id: Caller,
    workspaceId: string,
    range: AdDateRange = "7d",
  ): Promise<WorkspaceAdsResult> {
    const qs = range !== "7d" ? `?range=${encodeURIComponent(range)}` : "";
    const res = await api<WorkspaceAdsResult>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/items${qs}`,
    );
    return {
      platforms: res.platforms,
      ads: Array.isArray(res.ads) ? res.ads : [],
      accountIssues: Array.isArray(res.accountIssues) ? res.accountIssues : [],
      boundAccounts: Array.isArray(res.boundAccounts) ? res.boundAccounts : [],
      boundAccountCount: typeof res.boundAccountCount === "number" ? res.boundAccountCount : 0,
    };
  },
  setAdStatus(
    id: Caller,
    workspaceId: string,
    platform: AdPlatform,
    accountId: string,
    adId: string,
    enabled: boolean,
  ): Promise<{ platform: AdPlatform; accountId: string; adId: string; enabled: boolean }> {
    return apiMethod<{
      platform: AdPlatform;
      accountId: string;
      adId: string;
      enabled: boolean;
    }>(
      id,
      "PATCH",
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/items/${encodeURIComponent(platform)}/${encodeURIComponent(accountId)}/${encodeURIComponent(adId)}/status`,
      { enabled },
    );
  },
  async listDailySpend(
    id: Caller,
    workspaceId: string,
    days = 7,
  ): Promise<WorkspaceAdDailySpendResult> {
    const res = await api<WorkspaceAdDailySpendResult>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/daily-spend?days=${encodeURIComponent(String(days))}`,
    );
    return {
      platforms: res.platforms,
      daily: Array.isArray(res.daily) ? res.daily : [],
      currencies: Array.isArray(res.currencies) ? res.currencies : [],
      isMultiCurrency: Boolean(res.isMultiCurrency),
      partialError: Boolean(res.partialError),
      boundAccountCount: typeof res.boundAccountCount === "number" ? res.boundAccountCount : 0,
    };
  },
  createCampaign(
    id: Caller,
    workspaceId: string,
    input: {
      platform: AdPlatform;
      accountId: string;
      name: string;
      objective: AdCampaignObjective;
      dailyBudget?: number;
    },
  ): Promise<{
    id: string;
    platform: AdPlatform;
    accountId: string;
    name: string;
    objective: AdCampaignObjective;
    status: "PAUSED";
    dailyBudget?: number;
  }> {
    return api(id, `/workspaces/${encodeURIComponent(workspaceId)}/ads/campaigns`, input);
  },
  async listCampaigns(
    id: Caller,
    workspaceId: string,
    range: AdDateRange = "7d",
  ): Promise<WorkspaceAdCampaignsResult> {
    const qs = range !== "7d" ? `?range=${encodeURIComponent(range)}` : "";
    const res = await api<WorkspaceAdCampaignsResult>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/campaigns${qs}`,
    );
    return {
      platforms: res.platforms,
      campaigns: Array.isArray(res.campaigns) ? res.campaigns : [],
      boundAccounts: Array.isArray(res.boundAccounts) ? res.boundAccounts : [],
      boundAccountCount: typeof res.boundAccountCount === "number" ? res.boundAccountCount : 0,
    };
  },
  setCampaignStatus(
    id: Caller,
    workspaceId: string,
    platform: AdPlatform,
    accountId: string,
    campaignId: string,
    enabled: boolean,
  ): Promise<{ platform: AdPlatform; accountId: string; campaignId: string; enabled: boolean }> {
    return apiMethod<{
      platform: AdPlatform;
      accountId: string;
      campaignId: string;
      enabled: boolean;
    }>(
      id,
      "PATCH",
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/campaigns/${encodeURIComponent(platform)}/${encodeURIComponent(accountId)}/${encodeURIComponent(campaignId)}/status`,
      { enabled },
    );
  },
  setAdSetStatus(
    id: Caller,
    workspaceId: string,
    platform: AdPlatform,
    accountId: string,
    adsetId: string,
    enabled: boolean,
  ): Promise<{ platform: AdPlatform; accountId: string; adsetId: string; enabled: boolean }> {
    return apiMethod<{
      platform: AdPlatform;
      accountId: string;
      adsetId: string;
      enabled: boolean;
    }>(
      id,
      "PATCH",
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/adsets/${encodeURIComponent(platform)}/${encodeURIComponent(accountId)}/${encodeURIComponent(adsetId)}/status`,
      { enabled },
    );
  },
  updateAdSetBudget(
    id: Caller,
    workspaceId: string,
    platform: AdPlatform,
    accountId: string,
    adsetId: string,
    dailyBudget: number,
  ): Promise<{ platform: AdPlatform; accountId: string; adsetId: string; dailyBudget: number }> {
    return apiMethod<{
      platform: AdPlatform;
      accountId: string;
      adsetId: string;
      dailyBudget: number;
    }>(
      id,
      "PATCH",
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/adsets/${encodeURIComponent(platform)}/${encodeURIComponent(accountId)}/${encodeURIComponent(adsetId)}/budget`,
      { dailyBudget },
    );
  },
  pauseFlaggedAdSets(
    id: Caller,
    workspaceId: string,
    items: { platform: AdPlatform; accountId: string; adsetId: string }[],
  ): Promise<{ results: PauseFlaggedItemResult[] }> {
    return api<{ results: PauseFlaggedItemResult[] }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/ads/adsets/pause-flagged`,
      { items },
    );
  },
};

export interface Workspace {
  id: string;
  name: string;
}
export type ConversationRunStatus = "running" | "succeeded" | "failed";

export interface Conversation {
  id: string;
  workspaceId: string;
  title: string;
  source?: "chat" | "scheduled_task";
  taskId?: string | null;
  taskTitle?: string | null;
  taskRunStartedAt?: string | null;
  pinnedAt?: string | null;
  lastRunId?: string | null;
  lastRunStatus?: ConversationRunStatus | null;
}
export interface ThoughtSummary {
  toolCount: number;
  reasoningCount: number;
}
export interface StoredMessage {
  id: string;
  conversationId: string;
  runId: string | null;
  role: "user" | "assistant";
  content: Part[];
  error: string | null;
  createdAt: string;
  durationMs?: number | null;
  thoughtSummary?: ThoughtSummary | null;
}
export interface ActiveRunSnapshot {
  runId: string;
  startedAt: string;
  lastEventId: string;
  parts: Part[];
}

export interface ConversationHistory {
  messages: StoredMessage[];
  activeRunId: string | null;
  activeRunSnapshot?: ActiveRunSnapshot | null;
}

export type AssetKind = "image" | "video" | "document" | "file";
export type AssetSource = "upload" | "generated" | "deliverable";

export interface AssetInfo {
  id: string;
  workspaceId: string;
  name: string;
  kind: AssetKind;
  source: AssetSource;
  ossKey: string;
  url: string;
  mimeType: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  tags: string[];
  createdAt: string;
}

export interface ScopedStsResult {
  accessKeyId: string;
  accessKeySecret: string;
  securityToken: string;
  expiration: string;
  bucket: string;
  region: string;
  uploadEndpoint: string;
  publicBase: string;
  keyPrefix: string;
}

export interface RegisterAssetBody {
  name: string;
  kind: AssetKind;
  url: string;
  mimeType: string;
  bytes: number;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  tags?: string[];
}

export const assetsApi = {
  issueSts(id: Caller, workspaceId: string) {
    return api<ScopedStsResult>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/uploads/sts`,
      {},
    );
  },
  checkNameAvailable(id: Caller, workspaceId: string, name: string) {
    const q = new URLSearchParams({ name });
    return api<{ available: true; name: string }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/assets/name-available?${q}`,
    );
  },
  register(id: Caller, workspaceId: string, body: RegisterAssetBody) {
    return api<AssetInfo>(id, `/workspaces/${encodeURIComponent(workspaceId)}/assets`, body);
  },
  list(
    id: Caller,
    workspaceId: string,
    opts?: { kind?: AssetKind; kinds?: AssetKind[]; tag?: string; limit?: number },
  ) {
    const q = new URLSearchParams();
    if (opts?.kind) q.set("kind", opts.kind);
    if (opts?.kinds && opts.kinds.length > 0) q.set("kinds", opts.kinds.join(","));
    if (opts?.tag) q.set("tag", opts.tag);
    if (opts?.limit) q.set("limit", String(opts.limit));
    const suffix = q.size ? `?${q}` : "";
    return api<{ assets: AssetInfo[] }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/assets${suffix}`,
    );
  },
  update(
    id: Caller,
    workspaceId: string,
    assetId: string,
    patch: { name?: string; tags?: string[] },
  ) {
    return apiMethod<AssetInfo>(
      id,
      "PATCH",
      `/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(assetId)}`,
      patch,
    );
  },
  remove(id: Caller, workspaceId: string, assetId: string) {
    return apiMethod<{ deleted: true }>(
      id,
      "DELETE",
      `/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(assetId)}`,
    );
  },
  filePath(assetId: string) {
    return `${cachedDaemonBase}/api/cloud/assets/${encodeURIComponent(assetId)}/file`;
  },
  /** 流式读取可预览文本文档(经本机 Daemon 代理或 CDN 直链,截断到 maxBytes 防大文件卡死)。 */
  async fetchPreviewText(id: Caller, downloadPath: string, maxBytes = 256 * 1024) {
    const isSameOriginApi = downloadPath.startsWith("/api/") && !downloadPath.startsWith("//");
    const targetUrl = isSameOriginApi ? await cloudApiUrl(downloadPath) : downloadPath;
    const res = await fetch(
      targetUrl,
      isSameOriginApi
        ? {
            headers: headers(id),
          }
        : undefined,
    );
    if (!res.ok) throw new ApiError(res.status, `读取失败(${res.status})`);
    if (!res.body) {
      const text = await res.text();
      return {
        text: text.slice(0, maxBytes),
        truncated: text.length > maxBytes,
      };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let text = "";
    let bytes = 0;
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          const allowed = value.byteLength - (bytes - maxBytes);
          if (allowed > 0) {
            text += decoder.decode(value.subarray(0, allowed), { stream: false });
          }
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        text += decoder.decode(value, { stream: true });
      }
      if (!truncated) text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    return { text, truncated };
  },
};

export interface SetupCardEnvVar {
  key: string;
  label?: string;
  description?: string;
  isSecret?: boolean;
  required?: boolean;
}

export interface SetupCardMcpServer {
  slug: string;
  name: string;
  url: string;
  transport: "http" | "sse";
  authType: "none" | "headers" | "oauth";
  description?: string;
}

export type RunCard =
  | {
      kind: "image_preview";
      assetId: string;
      name: string;
      url: string;
      tags: string[];
      width?: number;
      height?: number;
    }
  | {
      kind: "video_player";
      assetId: string;
      name: string;
      url: string;
      durationSec?: number;
    }
  | {
      kind: "file_delivery";
      assetId: string;
      filename: string;
      downloadPath: string;
      mimeType: string;
      bytes?: number;
    }
  | {
      kind: "approval";
      approvalId: string;
      approvalKind: "publish" | "reply" | "config" | "kb_append";
      title?: string;
    }
  | {
      kind: "media_task";
      taskId: string;
      title: string;
      operation: string;
    }
  | {
      kind: "setup";
      setupId: string;
      title: string;
      description?: string;
      envVars: SetupCardEnvVar[];
      mcpServers: SetupCardMcpServer[];
    }
  | {
      kind: "private_dm_actions";
      workspaceId: string;
      messageIds: string[];
      title?: string;
    };

export type ApprovalStatus =
  | "pending"
  | "approved"
  | "executing"
  | "succeeded"
  | "failed"
  | "rejected"
  | "withdrawn";

export type ApprovalKind = "publish" | "reply" | "config" | "kb_append";

export interface PublishMediaItem {
  assetId?: string;
  url: string;
  kind: "image" | "video" | "document";
  name?: string;
}

export interface PublishTarget {
  connectionId: string;
  platform: string;
  handle?: string;
  title?: string;
  body?: string;
  hashtags?: string[];
  scheduleAt?: string | null;
  options?: Record<string, unknown>;
}

export interface PreflightFinding {
  code: string;
  level: "block" | "warn";
  message: string;
  connectionId?: string;
  platform?: string;
}

export interface PublishPayload {
  title?: string;
  body: string;
  hashtags: string[];
  media: PublishMediaItem[];
  coverUrl?: string | null;
  scheduleAt?: string | null;
  why?: string;
  targets: PublishTarget[];
  preflightWarns?: PreflightFinding[];
}

export type PublishTargetResultStatus =
  | "succeeded"
  | "scheduled"
  | "cancelled"
  | "processing"
  | "failed"
  | "unconfirmed";

export interface PublishTargetResult {
  connectionId: string;
  platform: string;
  handle?: string;
  status: PublishTargetResultStatus;
  idempotencyKey: string;
  jobId?: string;
  scheduleJobId?: string;
  postId?: string;
  postUrl?: string;
  error?: string;
  errorCode?: string;
  updatedAt: string;
}

export interface PublishResult {
  targets: PublishTargetResult[];
  summary?: string;
}

export interface ApprovalRecord {
  id: string;
  tenantId: string;
  workspaceId: string;
  conversationId: string | null;
  runId: string | null;
  kind: ApprovalKind;
  status: ApprovalStatus;
  version: number;
  executionSeq: number;
  payload: PublishPayload;
  result: PublishResult | null;
  signedBy: string | null;
  signedAt: string | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  rejectReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export const approvalsApi = {
  async list(
    id: Caller,
    workspaceId: string,
    opts?: { status?: ApprovalStatus; limit?: number },
  ): Promise<ApprovalRecord[]> {
    const qs = new URLSearchParams();
    if (opts?.status) qs.set("status", opts.status);
    if (opts?.limit) qs.set("limit", String(opts.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const res = await api<{ items?: ApprovalRecord[] }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/approvals${suffix}`,
    );
    return Array.isArray(res.items) ? res.items : [];
  },
  get(id: Caller, approvalId: string, opts?: { refresh?: boolean }): Promise<ApprovalRecord> {
    const q = opts?.refresh === false ? "?refresh=0" : "";
    return api<ApprovalRecord>(id, `/approvals/${encodeURIComponent(approvalId)}${q}`);
  },
  edit(
    id: Caller,
    approvalId: string,
    payload: Partial<PublishPayload>,
    version?: number,
  ): Promise<ApprovalRecord> {
    return apiMethod<ApprovalRecord>(id, "PATCH", `/approvals/${encodeURIComponent(approvalId)}`, {
      payload,
      ...(version !== undefined ? { version } : {}),
    });
  },
  sign(id: Caller, approvalId: string, version?: number): Promise<ApprovalRecord> {
    return api<ApprovalRecord>(id, `/approvals/${encodeURIComponent(approvalId)}/sign`, {
      ...(version !== undefined ? { version } : {}),
    });
  },
  reject(
    id: Caller,
    approvalId: string,
    reason?: string,
    version?: number,
  ): Promise<ApprovalRecord> {
    return api<ApprovalRecord>(id, `/approvals/${encodeURIComponent(approvalId)}/reject`, {
      ...(reason ? { reason } : {}),
      ...(version !== undefined ? { version } : {}),
    });
  },
  retry(id: Caller, approvalId: string, version?: number): Promise<ApprovalRecord> {
    return api<ApprovalRecord>(id, `/approvals/${encodeURIComponent(approvalId)}/retry`, {
      ...(version !== undefined ? { version } : {}),
    });
  },
  cancelSchedule(
    id: Caller,
    approvalId: string,
    opts?: { version?: number; connectionId?: string },
  ): Promise<ApprovalRecord> {
    return api<ApprovalRecord>(id, `/approvals/${encodeURIComponent(approvalId)}/cancel-schedule`, {
      ...(opts?.version !== undefined ? { version: opts.version } : {}),
      ...(opts?.connectionId ? { connectionId: opts.connectionId } : {}),
    });
  },
};

export type TaskStatus =
  | "pending"
  | "running"
  | "waiting"
  | "paused"
  | "completed"
  | "failed"
  | "canceled";

export type TaskOrigin = "user" | "system";
export type TaskSessionMode = "isolated" | "thread";
export type TaskOverlapPolicy = "skip" | "queue";
export type TaskDeliveryMode = "action_needed" | "always" | "failure_only" | "never";
export type TaskDeliveryChannelType = "in_app" | "email" | "feishu_webhook";

export interface TaskDeliveryPolicy {
  mode: TaskDeliveryMode;
  channels: TaskDeliveryChannelType[];
  emailTo?: string | null;
  feishuChannelId?: string | null;
}

export interface TaskCheckpoint {
  summary?: string;
  cursor?: Record<string, unknown>;
  updatedAt?: string;
  lastRunId?: string;
}

export type TaskRunStatus =
  | "pending"
  | "running"
  | "waiting"
  | "completed"
  | "skipped"
  | "failed"
  | "canceled";

export type TaskRunTriggerSource = "cron" | "manual" | "event" | "retry";

export interface TaskRunArtifacts {
  approvalIds?: string[];
  assetIds?: string[];
  [key: string]: unknown;
}

export interface TaskRunItem {
  id: string;
  tenantId: string;
  workspaceId: string;
  taskId: string;
  triggerSource: TaskRunTriggerSource;
  scheduledFor: string | null;
  status: TaskRunStatus;
  conversationId: string | null;
  agentRunId: string | null;
  zeroToken: boolean;
  summary: string | null;
  artifacts: TaskRunArtifacts | null;
  durationMs: number | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type TaskSpec =
  | {
      kind: "code";
      handler: string;
      input?: Record<string, unknown>;
    }
  | {
      kind: "agent";
      prompt: string;
      agent?: string;
      input?: Record<string, unknown>;
    };

export type TaskSchedule =
  | {
      kind: "once";
      runAt: string;
      label?: string;
    }
  | {
      kind: "interval";
      everySec: number;
      label?: string;
    }
  | {
      kind: "cron";
      expr: string;
      timezone?: string;
      label?: string;
    };

export type TaskNoteEntryKind = "info" | "step" | "wait" | "error" | "result";

export interface TaskNoteEntry {
  seq: number;
  at: string;
  kind: TaskNoteEntryKind;
  message: string;
  data?: Record<string, unknown>;
}

export interface TaskNote {
  nextSeq: number;
  entries: TaskNoteEntry[];
  state: Record<string, unknown>;
}

export interface TaskPolicy {
  maxRetries: number;
  retryBackoffSec: number;
  recurringOnFailure: "reschedule" | "fail";
  maxConsecutiveFailures: number;
  misfireMode: "fire_once" | "skip_if_late";
  misfireGraceSec: number;
}

export interface SchedulePreviewResult {
  schedule: TaskSchedule | null;
  label: string | null;
  nextRuns: string[];
}

export interface TaskHealthReport {
  checkedAt: string;
  healthy: boolean;
  totalScanned: number;
  statusCounts: Record<TaskStatus, number>;
  criticalCount: number;
  warnCount: number;
  repairedCount: number;
  findings: Array<{
    code: string;
    severity: "critical" | "warn";
    taskId: string;
    title: string;
    message: string;
  }>;
}

export interface TaskItem {
  id: string;
  tenantId: string;
  workspaceId: string;
  conversationId: string | null;
  parentId: string | null;
  templateId: string | null;
  templateParams: Record<string, unknown> | null;
  title: string;
  origin?: TaskOrigin;
  status: TaskStatus;
  version: number;
  spec: TaskSpec;
  schedule: TaskSchedule | null;
  nextRunAt: string | null;
  policy: TaskPolicy;
  sessionMode?: TaskSessionMode;
  overlapPolicy?: TaskOverlapPolicy;
  deliveryPolicy?: TaskDeliveryPolicy;
  engineKind?: string | null;
  modelId?: string | null;
  checkpoint?: TaskCheckpoint | null;
  lastRunId?: string | null;
  lastRunStatus?: TaskRunStatus | null;
  lastRunAt?: string | null;
  disabledTools: string[];
  subscriptions: string[];
  note: TaskNote;
  waitReason: string | null;
  waitTimeoutAt: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface CreateTaskPayload {
  title?: string;
  prompt?: string;
  parentId?: string | null;
  conversationId?: string | null;
  spec?: TaskSpec;
  schedule?: TaskSchedule | null;
  scheduleText?: string | null;
  timezone?: string;
  sessionMode?: TaskSessionMode;
  overlapPolicy?: TaskOverlapPolicy;
  deliveryPolicy?: Partial<TaskDeliveryPolicy>;
  engineKind?: string | null;
  modelId?: string | null;
  disabledTools?: string[];
  subscriptions?: string[];
  initialState?: Record<string, unknown>;
  autoWake?: boolean;
}

export interface UpdateTaskPayload {
  title?: string;
  prompt?: string;
  spec?: TaskSpec;
  schedule?: TaskSchedule | null;
  scheduleText?: string | null;
  timezone?: string;
  sessionMode?: TaskSessionMode;
  overlapPolicy?: TaskOverlapPolicy;
  deliveryPolicy?: Partial<TaskDeliveryPolicy>;
  engineKind?: string | null;
  modelId?: string | null;
}

export const tasksApi = {
  previewSchedule(
    _id: Caller,
    body: {
      schedule?: TaskSchedule | null;
      scheduleText?: string | null;
      timezone?: string;
      count?: number;
    },
  ): Promise<SchedulePreviewResult> {
    return localApi<SchedulePreviewResult>("/local-tasks/preview-schedule", body);
  },
  async health(_id: Caller, workspaceId: string): Promise<TaskHealthReport> {
    const items = await tasksApi.list(null, workspaceId);
    const statusCounts: Record<TaskStatus, number> = {
      pending: 0,
      running: 0,
      waiting: 0,
      paused: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
    };
    for (const item of items) {
      statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;
    }
    return {
      checkedAt: new Date().toISOString(),
      healthy: statusCounts.failed === 0,
      totalScanned: items.length,
      statusCounts,
      criticalCount: statusCounts.failed,
      warnCount: 0,
      repairedCount: 0,
      findings: [],
    };
  },
  async list(
    _id: Caller,
    workspaceId: string,
    opts?: {
      status?: TaskStatus;
      parentId?: string | "root";
      conversationId?: string;
      limit?: number;
    },
  ): Promise<TaskItem[]> {
    const qs = new URLSearchParams();
    if (opts?.status) qs.set("status", opts.status);
    if (opts?.limit) qs.set("limit", String(opts.limit));
    const suffix = qs.size ? `?${qs}` : "";
    const res = await localApi<{ items?: TaskItem[] }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/local-tasks${suffix}`,
    );
    return Array.isArray(res.items) ? res.items : [];
  },
  get(_id: Caller, taskId: string): Promise<TaskItem> {
    return localApi<TaskItem>(`/local-tasks/${encodeURIComponent(taskId)}`);
  },
  async listChildren(_id: Caller, _taskId: string): Promise<TaskItem[]> {
    return [];
  },
  create(_id: Caller, workspaceId: string, body: CreateTaskPayload): Promise<TaskItem> {
    return localApi<TaskItem>(`/workspaces/${encodeURIComponent(workspaceId)}/local-tasks`, body);
  },
  update(_id: Caller, taskId: string, body: UpdateTaskPayload): Promise<TaskItem> {
    return localApiMethod<TaskItem>("PATCH", `/local-tasks/${encodeURIComponent(taskId)}`, body);
  },
  wake(
    _id: Caller,
    taskId: string,
  ): Promise<{
    executed: boolean;
    reason: string | null;
    task: TaskItem | null;
    run?: TaskRunItem | null;
  }> {
    return localApi<{
      executed: boolean;
      reason: string | null;
      task: TaskItem | null;
      run?: TaskRunItem | null;
    }>(`/local-tasks/${encodeURIComponent(taskId)}/wake`, {});
  },
  pause(_id: Caller, taskId: string, reason?: string): Promise<TaskItem> {
    return localApi<TaskItem>(
      `/local-tasks/${encodeURIComponent(taskId)}/pause`,
      reason ? { reason } : {},
    );
  },
  resume(_id: Caller, taskId: string): Promise<TaskItem> {
    return localApi<TaskItem>(`/local-tasks/${encodeURIComponent(taskId)}/resume`, {});
  },
  runNow(
    _id: Caller,
    taskId: string,
  ): Promise<{
    executed: boolean;
    reason: string | null;
    task: TaskItem | null;
    run: TaskRunItem | null;
  }> {
    return localApi<{
      executed: boolean;
      reason: string | null;
      task: TaskItem | null;
      run: TaskRunItem | null;
    }>(`/local-tasks/${encodeURIComponent(taskId)}/run-now`, {});
  },
  async listRuns(_id: Caller, taskId: string, limit = 50): Promise<TaskRunItem[]> {
    const res = await localApi<{ items?: TaskRunItem[] }>(
      `/local-tasks/${encodeURIComponent(taskId)}/runs?limit=${encodeURIComponent(String(limit))}`,
    );
    return Array.isArray(res.items) ? res.items : [];
  },
  retryRun(
    _id: Caller,
    runId: string,
  ): Promise<{
    executed: boolean;
    reason: string | null;
    task: TaskItem | null;
    run: TaskRunItem | null;
  }> {
    return localApi<{
      executed: boolean;
      reason: string | null;
      task: TaskItem | null;
      run: TaskRunItem | null;
    }>(`/local-task-runs/${encodeURIComponent(runId)}/retry`, {});
  },
  cancel(
    _id: Caller,
    taskId: string,
    opts?: { reason?: string; cascadeChildren?: boolean },
  ): Promise<TaskItem> {
    return localApi<TaskItem>(`/local-tasks/${encodeURIComponent(taskId)}/cancel`, opts ?? {});
  },
};

export interface ChannelDeliveryStatus {
  status: "sent" | "skipped" | "failed" | "unconfigured";
  at: string;
  reason?: string;
}

export interface NotificationItem {
  id: string;
  tenantId: string;
  workspaceId: string;
  userId: string | null;
  taskId: string | null;
  taskRunId: string | null;
  kind: "task_run_completed" | "task_run_approval" | "task_run_failed" | "task_circuit_broken";
  severity: "info" | "warn" | "error";
  title: string;
  body: string;
  actionLink: string | null;
  metadata: Record<string, unknown>;
  deliveries: Record<string, ChannelDeliveryStatus>;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryChannelItem {
  id: string;
  workspaceId: string;
  kind: "feishu_webhook";
  name: string;
  maskedWebhook: string;
  hasSigningSecret: boolean;
  isDefault: boolean;
  enabled: boolean;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export const notificationsApi = {
  list(
    id: Caller,
    workspaceId: string,
    opts?: { unreadOnly?: boolean; limit?: number },
  ): Promise<{ items: NotificationItem[]; unreadCount: number }> {
    const qs = new URLSearchParams();
    if (opts?.unreadOnly) qs.set("unreadOnly", "true");
    if (opts?.limit) qs.set("limit", String(opts.limit));
    const suffix = qs.size ? `?${qs}` : "";
    return api<{ items: NotificationItem[]; unreadCount: number }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/notifications${suffix}`,
    );
  },
  markRead(id: Caller, notificationId: string): Promise<NotificationItem> {
    return api<NotificationItem>(
      id,
      `/notifications/${encodeURIComponent(notificationId)}/read`,
      {},
    );
  },
  markAllRead(id: Caller, workspaceId: string): Promise<{ ok: boolean; count: number }> {
    return api<{ ok: boolean; count: number }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/notifications/read-all`,
      {},
    );
  },
};

export const deliveryChannelsApi = {
  async list(id: Caller, workspaceId: string): Promise<DeliveryChannelItem[]> {
    const res = await api<{ items?: DeliveryChannelItem[] }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/delivery-channels`,
    );
    return Array.isArray(res.items) ? res.items : [];
  },
  create(
    id: Caller,
    workspaceId: string,
    body: {
      name: string;
      webhookUrl: string;
      signingSecret?: string | null;
      isDefault?: boolean;
      enabled?: boolean;
    },
  ): Promise<DeliveryChannelItem> {
    return api<DeliveryChannelItem>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/delivery-channels`,
      { kind: "feishu_webhook", ...body },
    );
  },
  update(
    id: Caller,
    channelId: string,
    body: {
      name?: string;
      webhookUrl?: string;
      signingSecret?: string | null;
      isDefault?: boolean;
      enabled?: boolean;
    },
  ): Promise<DeliveryChannelItem> {
    return apiMethod<DeliveryChannelItem>(
      id,
      "PATCH",
      `/delivery-channels/${encodeURIComponent(channelId)}`,
      body,
    );
  },
  remove(id: Caller, channelId: string): Promise<{ ok: boolean }> {
    return apiMethod<{ ok: boolean }>(
      id,
      "DELETE",
      `/delivery-channels/${encodeURIComponent(channelId)}`,
    );
  },
  test(id: Caller, channelId: string): Promise<{ ok: boolean; reason: string }> {
    return api<{ ok: boolean; reason: string }>(
      id,
      `/delivery-channels/${encodeURIComponent(channelId)}/test`,
      {},
    );
  },
};

/** 回合事件(packages/shared/src/runs.ts 的 RunEvent)。 */
export type RunEvent =
  | { type: "session"; sessionId: string }
  | { type: "message"; msg: unknown }
  | { type: "card"; card: RunCard }
  | { type: "done" }
  | { type: "error"; error: string };

/** 瞬态网关/部署切换状态码:控制面重启切换那 2 秒内 nginx 可能短暂回 502/503/504,应退避重连而非直接报错。 */
const TRANSIENT_SSE_STATUSES = new Set([429, 502, 503, 504]);
const MAX_SSE_RETRIES = 8;

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortRun(id: Caller, runId: string): Promise<{ ok: true }> {
  return api<{ ok: true }>(id, `/runs/${encodeURIComponent(runId)}/abort`, {});
}

export function abortConversationRun(
  id: Caller,
  conversationId: string,
): Promise<{ ok: true; aborted: boolean }> {
  return api<{ ok: true; aborted: boolean }>(
    id,
    `/conversations/${encodeURIComponent(conversationId)}/abort`,
    {},
  );
}

/**
 * 读回合事件流(SSE)。用 fetch 不用 EventSource:要带身份头。
 * 断线或遇瞬态 502/503/504 时带上最后一条的 id 退避重连续读(服务端按 Last-Event-ID 接着给),读到 done / error 结束。
 * 连续多次断开都没读到新事件(比如事件流已经过期,服务端读不到终态就关流)就放弃,不无限重连。
 */
export async function* runEvents(
  id: Caller,
  runId: string,
  signal: AbortSignal,
  afterId = "0",
): AsyncGenerator<RunEvent> {
  let last = afterId || "0";
  let failures = 0;
  while (!signal.aborted) {
    let res: Response;
    try {
      res = await fetch(await cloudApiUrl(`/runs/${encodeURIComponent(runId)}/events`), {
        headers: headers(id, { accept: "text/event-stream", "last-event-id": last }),
        signal,
      });
    } catch (err) {
      if (signal.aborted) return;
      if (++failures > MAX_SSE_RETRIES) throw err;
      await sleepAbortable(Math.min(5000, 1000 * failures), signal);
      continue;
    }
    if (!res.ok || !res.body) {
      if (TRANSIENT_SSE_STATUSES.has(res.status) && ++failures <= MAX_SSE_RETRIES) {
        // 立刻取消错误响应体释放底层连接槽，避免重试期间占用 HTTP/1.1 连接
        void res.body?.cancel().catch(() => {});
        await sleepAbortable(Math.min(5000, 1000 * failures), signal);
        continue;
      }
      throw await errorOf(res);
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let cut = buf.indexOf("\n\n");
        while (cut >= 0) {
          const frame = parseFrame(buf.slice(0, cut));
          buf = buf.slice(cut + 2);
          cut = buf.indexOf("\n\n");
          if (!frame) continue;
          // 读到任何一帧(包括心跳)才算连上了;连上就被关的才算失败。回合长时间安静时只有心跳
          failures = 0;
          if (frame.event === "ping") continue;
          if (frame.id) last = frame.id;
          const event = JSON.parse(frame.data) as RunEvent;
          yield event;
          if (event.type === "done" || event.type === "error") return;
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      if (failures >= MAX_SSE_RETRIES) throw err;
    } finally {
      reader.releaseLock();
    }
    if (signal.aborted) return;
    // 流断了但还没到终态:接着读;一直读不到新事件就算断了
    if (++failures > MAX_SSE_RETRIES) throw new Error("和服务器的连接断了,这一回合的进度读不到了");
    await sleepAbortable(Math.min(5000, 500 * failures), signal);
  }
}

function parseFrame(raw: string): { id?: string; event?: string; data: string } | null {
  const out: { id?: string; event?: string; data: string } = { data: "" };
  const data: string[] = [];
  for (const line of raw.split("\n")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const key = line.slice(0, i);
    const val = line.slice(i + 1).replace(/^ /, "");
    if (key === "id") out.id = val;
    else if (key === "event") out.event = val;
    else if (key === "data") data.push(val);
  }
  out.data = data.join("\n");
  return out.event || out.data ? out : null;
}

export interface AnalyticsSocialDailyPoint {
  date: string;
  pending: boolean;
  fans: number | null;
  fansAdded: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  postsTotal: number;
  postsByPlatform: Record<string, number>;
}

export interface AnalyticsTopPost {
  postId: string;
  connectionId: string;
  platform: string;
  title: string;
  thumbnail: string;
  url: string;
  publishedDate: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
}

export interface AnalyticsAdsDailyPoint {
  date: string;
  pending: boolean;
  active: number | null;
  spendMeta: number;
  spendTikTok: number;
  spendTotal: number;
}

export interface WorkspaceAnalyticsResponse {
  range: { start: string; end: string };
  asOf: string | null;
  syncInProgress?: number;
  accounts: {
    connectionId: string;
    platform: string;
    alias: string | null;
    displayName?: string | null;
    username?: string | null;
    disabled: boolean;
  }[];
  adAccounts: {
    platform: AdPlatform;
    adAccountId: string;
    alias: string | null;
  }[];
  social: {
    daily: AnalyticsSocialDailyPoint[];
    summary: {
      fans: number | null;
      fansGain: number | null;
      views: number | null;
      likes: number | null;
      comments: number | null;
      postsTotal: number;
    };
    prevSummary: {
      views: number | null;
      likes: number | null;
      comments: number | null;
      postsTotal: number;
    };
    topPosts: AnalyticsTopPost[];
    hasData: boolean;
  };
  ads: {
    daily: AnalyticsAdsDailyPoint[];
    summary: {
      activeToday: number | null;
      spendTotal: number;
      currencies: string[];
    };
    prevSummary: {
      spendTotal: number;
    };
    hasData: boolean;
  };
}

export const analyticsApi = {
  get(
    id: Caller,
    workspaceId: string,
    params: {
      start: string;
      end: string;
      connectionId?: string | null;
      adAccountKeys?: string[] | null;
    },
  ): Promise<WorkspaceAnalyticsResponse> {
    const qs = new URLSearchParams({ start: params.start, end: params.end });
    if (params.connectionId) qs.set("connectionId", params.connectionId);
    if (params.adAccountKeys && params.adAccountKeys.length > 0) {
      qs.set("adAccountKeys", params.adAccountKeys.join(","));
    }
    return api<WorkspaceAnalyticsResponse>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/analytics?${qs.toString()}`,
    );
  },
  sync(
    id: Caller,
    workspaceId: string,
  ): Promise<{ ok: boolean; enqueuedSocial: number; enqueuedAds: number; statDate: string }> {
    return api(id, `/workspaces/${encodeURIComponent(workspaceId)}/analytics/sync`, {});
  },
};

export type OnboardingStatus = "draft" | "processing" | "review" | "completed" | "failed";

export interface OnboardingProgressStep {
  id: "website" | "assets" | "account_posts" | "brand_docs" | "qa";
  label: string;
  status: "pending" | "running" | "done" | "skipped" | "error";
  detail?: string;
}

export interface OnboardingDocDraft {
  id: string;
  title: string;
  from: string;
  body: string;
}

export interface OnboardingQaDraft {
  q: string;
  a: string;
  from: string;
}

export interface OnboardingQuestionDraft {
  id: string;
  q: string;
  why: string;
  opts: string[];
}

export interface OnboardingAccountPersonaDraft {
  connectionId: string;
  platform: string;
  handle: string;
  filename: string;
  title: string;
  from: string;
  body: string;
  sampledPosts: number;
}

export interface OnboardingDraft {
  brandName?: string;
  docs: OnboardingDocDraft[];
  qa: OnboardingQaDraft[];
  questions: OnboardingQuestionDraft[];
  accounts?: OnboardingAccountPersonaDraft[];
}

export interface OnboardingStateView {
  workspaceId: string;
  status: OnboardingStatus;
  currentStep: number;
  siteUrl: string;
  sourceAssetIds: string[];
  progress: OnboardingProgressStep[];
  draft: OnboardingDraft | null;
  answers: Record<string, string>;
  error: string | null;
  skipped: boolean;
  completedAt: string | null;
}

export const onboardingApi = {
  get(id: Caller, workspaceId: string): Promise<OnboardingStateView> {
    return api<OnboardingStateView>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/onboarding`,
    );
  },
  saveBrand(
    id: Caller,
    workspaceId: string,
    body: { name?: string; siteUrl: string; sourceAssetIds: string[] },
  ): Promise<OnboardingStateView> {
    return apiMethod<OnboardingStateView>(
      id,
      "PUT",
      `/workspaces/${encodeURIComponent(workspaceId)}/onboarding/brand`,
      body,
    );
  },
  analyze(id: Caller, workspaceId: string): Promise<OnboardingStateView> {
    return api<OnboardingStateView>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/onboarding/analyze`,
      {},
    );
  },
  confirm(
    id: Caller,
    workspaceId: string,
    body: {
      docs: OnboardingDocDraft[];
      qa: OnboardingQaDraft[];
      answers: Record<string, string>;
      accounts?: OnboardingAccountPersonaDraft[];
    },
  ): Promise<OnboardingStateView> {
    return api<OnboardingStateView>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/onboarding/confirm`,
      body,
    );
  },
  skip(id: Caller, workspaceId: string): Promise<OnboardingStateView> {
    return api<OnboardingStateView>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/onboarding/skip`,
      {},
    );
  },
};

export const workspacesApi = {
  remove(id: Caller, workspaceId: string): Promise<{ ok: true; id: string }> {
    return apiMethod<{ ok: true; id: string }>(
      id,
      "DELETE",
      `/workspaces/${encodeURIComponent(workspaceId)}`,
    );
  },
};

export const conversationsApi = {
  update(
    id: Caller,
    conversationId: string,
    patch: { pinned?: boolean; title?: string },
  ): Promise<Conversation> {
    return apiMethod<Conversation>(
      id,
      "PATCH",
      `/conversations/${encodeURIComponent(conversationId)}`,
      patch,
    );
  },
  remove(id: Caller, conversationId: string): Promise<{ ok: true; id: string }> {
    return apiMethod<{ ok: true; id: string }>(
      id,
      "DELETE",
      `/conversations/${encodeURIComponent(conversationId)}`,
    );
  },
  promptSuggestion(
    id: Caller,
    conversationId: string,
    signal?: AbortSignal,
  ): Promise<{ suggestion: string | null }> {
    return api<{ suggestion: string | null }>(
      id,
      `/conversations/${encodeURIComponent(conversationId)}/prompt-suggestion`,
      undefined,
      signal,
    );
  },
  getMessageSteps(
    id: Caller,
    conversationId: string,
    messageId: string,
    signal?: AbortSignal,
  ): Promise<{ parts: Part[] }> {
    return api<{ parts: Part[] }>(
      id,
      `/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/steps`,
      undefined,
      signal,
    );
  },
};

export type KnowledgeArea = "brand" | "account" | "platform";

export interface KnowledgeDocItem {
  filename: string;
  area: KnowledgeArea;
  scope: string;
  title: string;
  summary: string;
  content: string;
  bytes: number;
  origin: string;
  readonly: boolean;
}

export const knowledgeApi = {
  async list(id: Caller, workspaceId: string): Promise<KnowledgeDocItem[]> {
    const res = await api<{ docs?: KnowledgeDocItem[] }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/knowledge`,
    );
    return Array.isArray(res.docs) ? res.docs : [];
  },
  save(
    id: Caller,
    workspaceId: string,
    filename: string,
    content: string,
  ): Promise<{ filename: string; bytes: number }> {
    return apiMethod<{ filename: string; bytes: number }>(
      id,
      "PUT",
      `/workspaces/${encodeURIComponent(workspaceId)}/knowledge/${encodeURIComponent(filename)}`,
      { content },
    );
  },
  remove(id: Caller, workspaceId: string, filename: string): Promise<{ ok: true }> {
    return apiMethod<{ ok: true }>(
      id,
      "DELETE",
      `/workspaces/${encodeURIComponent(workspaceId)}/knowledge/${encodeURIComponent(filename)}`,
    );
  },
  async extractFile(
    id: Caller,
    workspaceId: string,
    file: File,
  ): Promise<{ status: "ok" | "degraded"; method: string; text: string; error: string | null }> {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(
      await cloudApiUrl(`/workspaces/${encodeURIComponent(workspaceId)}/knowledge/extract`),
      {
        method: "POST",
        headers: headers(id),
        body: form,
      },
    );
    const data = (await res.json().catch(() => null)) as {
      status?: "ok" | "degraded";
      method?: string;
      text?: string;
      error?: string | null;
    } | null;
    if (!res.ok) {
      throw new ApiError(res.status, data?.error ?? "读取文档失败");
    }
    return {
      status: data?.status === "ok" ? "ok" : "degraded",
      method: data?.method ?? "unknown",
      text: data?.text ?? "",
      error: data?.error ?? null,
    };
  },
};

export type CommentStatus = "pending" | "replied" | "ignored" | "deleted";
export type CommentTabFilter = "all" | "pending" | "auto" | "replied" | "hidden";
export type CommentSortOrder = "newest" | "oldest" | "popular";
export type CommentTriageCategory = "praise" | "emoji" | "negative" | "question" | "other";

export type PraiseRuleAction = "auto_reply" | "manual" | "ignore";
export type EmojiRuleAction = "auto_reply" | "manual" | "ignore";
export type NegativeRuleAction = "hide" | "manual" | "ignore";
export type QuestionRuleAction = "kb_auto_reply" | "manual";

export interface ReplyRuleActions {
  praise: PraiseRuleAction;
  emoji: EmojiRuleAction;
  negative: NegativeRuleAction;
  question: QuestionRuleAction;
}

export interface ReplyQaSource {
  id: string;
  name: string;
  kind: "table" | "file" | "kb";
  filename: string;
  meta: string;
}

export interface AccountReplyRuleOverride {
  actions: ReplyRuleActions;
  body: string;
  qaSources: ReplyQaSource[];
}

export interface WorkspaceCommentReplyRules {
  defaults: AccountReplyRuleOverride;
  enabledByConnection: Record<string, boolean>;
  overridesByConnection: Record<string, AccountReplyRuleOverride>;
}

export interface CommentReplyEntry {
  text: string;
  sentAt: string;
  source: "manual" | "ai_assisted" | "auto";
  replyId?: string;
  actor?: string;
  idempotencyKey?: string;
  textZh?: string;
}

export interface CommentItem {
  id: string;
  connectionId: string;
  platform: string;
  accountHandle: string;
  postId: string;
  postTitle: string;
  postUrl: string;
  postThumbnail: string;
  remoteCommentId: string;
  author: string;
  authorAvatar: string;
  text: string;
  textZh?: string | null;
  likes: number;
  repliesCount: number;
  commentedAt: string;
  timestampSource: "platform" | "discovered";
  status: CommentStatus;
  hidden: boolean;
  hiddenAt: string | null;
  hiddenBy: string | null;
  deletedAt: string | null;
  deletedBy: string | null;
  draftReply: string | null;
  draftSources: string[];
  replies: CommentReplyEntry[];
  autoHandled: boolean;
  triageCategory: CommentTriageCategory | null;
  triageReason: string | null;
  watchedAt: string | null;
  unread: boolean;
}

export interface CommentTabCounts {
  all: number;
  pending: number;
  auto: number;
  replied: number;
  hidden: number;
}

export interface WorkspaceCommentsResponse {
  comments: CommentItem[];
  counts: CommentTabCounts;
  unreadCount: number;
  unreadTotal: number;
  pendingByConnection: Record<string, number>;
  blockedTotal: number;
  blockWords: string[];
  seenAt: string | null;
}

export interface CommentPostItem {
  postId: string;
  platform: string;
  title: string;
  url: string;
  thumbnail: string;
  comments: number;
  publishedAt: string | null;
  unread: number;
}

export interface CommentPostsPageResponse {
  connectionId: string;
  posts: CommentPostItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface CommentPullResponse extends WorkspaceCommentsResponse {
  read: number;
  added: number;
  skipped: string | null;
}

export const commentsApi = {
  list(
    id: Caller,
    workspaceId: string,
    opts?: {
      connectionId?: string;
      platform?: string;
      postId?: string;
      tab?: CommentTabFilter;
      q?: string;
      sort?: CommentSortOrder;
      limit?: number;
    },
  ): Promise<WorkspaceCommentsResponse> {
    const qs = new URLSearchParams();
    if (opts?.connectionId) qs.set("connectionId", opts.connectionId);
    if (opts?.platform) qs.set("platform", opts.platform);
    if (opts?.postId) qs.set("postId", opts.postId);
    if (opts?.tab) qs.set("tab", opts.tab);
    if (opts?.q) qs.set("q", opts.q);
    if (opts?.sort) qs.set("sort", opts.sort);
    if (opts?.limit !== undefined) qs.set("limit", String(opts.limit));
    const q = qs.toString();
    return api<WorkspaceCommentsResponse>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments${q ? `?${q}` : ""}`,
    );
  },
  listPosts(
    id: Caller,
    workspaceId: string,
    connectionId: string,
    cursor?: string,
  ): Promise<CommentPostsPageResponse> {
    const qs = new URLSearchParams({ connectionId });
    if (cursor) qs.set("cursor", cursor);
    return api<CommentPostsPageResponse>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/posts?${qs.toString()}`,
    );
  },
  pull(
    id: Caller,
    workspaceId: string,
    input: {
      connectionId: string;
      postId: string;
      postTitle?: string;
      postUrl?: string;
      postThumbnail?: string;
      accountHandle?: string;
    },
  ): Promise<CommentPullResponse> {
    return api<CommentPullResponse>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/pull`,
      input,
    );
  },
  markSeen(id: Caller, workspaceId: string): Promise<{ ok: true; seenAt: string }> {
    return api<{ ok: true; seenAt: string }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/seen`,
      {},
    );
  },
  touchActivity(id: Caller, workspaceId: string): Promise<{ ok: true }> {
    return api<{ ok: true }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/activity`,
      {},
    );
  },
  updateBlockWords(
    id: Caller,
    workspaceId: string,
    words: string[],
  ): Promise<{ ok: true; words: string[] }> {
    return apiMethod<{ ok: true; words: string[] }>(
      id,
      "PUT",
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/block-words`,
      { words },
    );
  },
  getRules(id: Caller, workspaceId: string): Promise<{ rules: WorkspaceCommentReplyRules }> {
    return api<{ rules: WorkspaceCommentReplyRules }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/rules`,
    );
  },
  updateRules(
    id: Caller,
    workspaceId: string,
    rules: WorkspaceCommentReplyRules,
  ): Promise<{ ok: true; rules: WorkspaceCommentReplyRules }> {
    return apiMethod<{ ok: true; rules: WorkspaceCommentReplyRules }>(
      id,
      "PUT",
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/rules`,
      { rules },
    );
  },
  generateDraft(
    id: Caller,
    workspaceId: string,
    commentId: string,
  ): Promise<{ comment: CommentItem }> {
    return api<{ comment: CommentItem }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/${encodeURIComponent(commentId)}/draft`,
      {},
    );
  },
  translate(
    id: Caller,
    workspaceId: string,
    commentIds: string[],
  ): Promise<{ translations: Record<string, string> }> {
    return api<{ translations: Record<string, string> }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/translate`,
      { commentIds },
    );
  },
  translateReply(
    id: Caller,
    workspaceId: string,
    commentId: string,
    replyIndex: number,
  ): Promise<{ textZh: string; cached: boolean }> {
    return api<{ textZh: string; cached: boolean }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/${encodeURIComponent(commentId)}/replies/translate`,
      { replyIndex },
    );
  },
  reply(
    id: Caller,
    workspaceId: string,
    commentId: string,
    text: string,
    idempotencyKey?: string,
  ): Promise<{ comment: CommentItem; deduplicated?: boolean }> {
    return api<{ comment: CommentItem; deduplicated?: boolean }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/${encodeURIComponent(commentId)}/reply`,
      idempotencyKey ? { text, idempotencyKey } : { text },
    );
  },
  moderate(
    id: Caller,
    workspaceId: string,
    commentId: string,
    action: "hide" | "unhide" | "delete",
  ): Promise<{ comment: CommentItem }> {
    return api<{ comment: CommentItem }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/${encodeURIComponent(commentId)}/moderate`,
      { action },
    );
  },
  setIgnored(
    id: Caller,
    workspaceId: string,
    commentId: string,
    ignored: boolean,
  ): Promise<{ comment: CommentItem }> {
    return api<{ comment: CommentItem }>(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/comments/${encodeURIComponent(commentId)}/ignore`,
      { ignored },
    );
  },
};

export interface BuiltinSkillInfo {
  slug: string;
  title: string;
  description: string;
  body: string;
  origin: "builtin";
}

export interface WorkspaceSkillInfo {
  id: string;
  tenantId: string;
  slug: string;
  title: string;
  description: string;
  body: string;
  enabled: boolean;
  createdBy: string;
  sourceConvId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  origin: "custom";
}

export const skillsApi = {
  list(id: Caller): Promise<{ custom: WorkspaceSkillInfo[]; builtin: BuiltinSkillInfo[] }> {
    return api<{ custom: WorkspaceSkillInfo[]; builtin: BuiltinSkillInfo[] }>(id, "/tenant/skills");
  },
  save(
    id: Caller,
    input: {
      slug: string;
      title: string;
      description: string;
      body: string;
      enabled?: boolean;
    },
  ): Promise<{ skill: WorkspaceSkillInfo }> {
    return api<{ skill: WorkspaceSkillInfo }>(id, "/tenant/skills", input);
  },
  update(
    id: Caller,
    slug: string,
    patch: { title?: string; description?: string; body?: string; enabled?: boolean },
  ): Promise<{ skill: WorkspaceSkillInfo }> {
    return apiMethod<{ skill: WorkspaceSkillInfo }>(
      id,
      "PATCH",
      `/tenant/skills/${encodeURIComponent(slug)}`,
      patch,
    );
  },
  remove(id: Caller, slug: string): Promise<{ ok: true }> {
    return apiMethod<{ ok: true }>(id, "DELETE", `/tenant/skills/${encodeURIComponent(slug)}`);
  },
};

export interface WorkspaceEnvVarInfo {
  id: string;
  key: string;
  maskedPreview: string;
  isSecret: boolean;
  description: string | null;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export const envVarsApi = {
  list(id: Caller): Promise<{ items: WorkspaceEnvVarInfo[] }> {
    return api<{ items: WorkspaceEnvVarInfo[] }>(id, "/tenant/env-vars");
  },
  upsert(
    id: Caller,
    input: { key: string; value: string; isSecret?: boolean; description?: string | null },
  ): Promise<{ item: WorkspaceEnvVarInfo }> {
    return apiMethod<{ item: WorkspaceEnvVarInfo }>(id, "PUT", "/tenant/env-vars", input);
  },
  importDotEnv(
    id: Caller,
    input: { raw: string; isSecret?: boolean },
  ): Promise<{ imported: number; items: WorkspaceEnvVarInfo[] }> {
    return api<{ imported: number; items: WorkspaceEnvVarInfo[] }>(
      id,
      "/tenant/env-vars/import",
      input,
    );
  },
  remove(id: Caller, key: string): Promise<{ ok: true }> {
    return apiMethod<{ ok: true }>(id, "DELETE", `/tenant/env-vars/${encodeURIComponent(key)}`);
  },
};

export interface WorkspaceMcpServerInfo {
  id: string;
  slug: string;
  name: string;
  url: string;
  transport: "http" | "sse";
  authType: "none" | "headers" | "oauth";
  headerNames: string[];
  hasHeaders: boolean;
  oauthStatus: "disconnected" | "connected" | "expired";
  enabled: boolean;
  description: string | null;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomMcpTestResult {
  ok: boolean;
  latencyMs: number;
  serverName?: string | null;
  toolCount?: number | null;
  sampleTools?: string[];
  error?: string;
}

export const mcpServersApi = {
  list(id: Caller): Promise<{ items: WorkspaceMcpServerInfo[] }> {
    return api<{ items: WorkspaceMcpServerInfo[] }>(id, "/tenant/mcp-servers");
  },
  create(
    id: Caller,
    input: {
      slug: string;
      name: string;
      url: string;
      transport: "http" | "sse";
      authType?: "none" | "headers" | "oauth";
      headers?: Record<string, string>;
      oauthClientId?: string | null;
      oauthClientSecret?: string | null;
      enabled?: boolean;
      description?: string | null;
    },
  ): Promise<{ item: WorkspaceMcpServerInfo }> {
    return api<{ item: WorkspaceMcpServerInfo }>(id, "/tenant/mcp-servers", input);
  },
  update(
    id: Caller,
    serverId: string,
    patch: {
      name?: string;
      url?: string;
      transport?: "http" | "sse";
      authType?: "none" | "headers" | "oauth";
      headers?: Record<string, string>;
      oauthClientId?: string | null;
      oauthClientSecret?: string | null;
      enabled?: boolean;
      description?: string | null;
    },
  ): Promise<{ item: WorkspaceMcpServerInfo }> {
    return apiMethod<{ item: WorkspaceMcpServerInfo }>(
      id,
      "PATCH",
      `/tenant/mcp-servers/${encodeURIComponent(serverId)}`,
      patch,
    );
  },
  remove(id: Caller, serverId: string): Promise<{ ok: true }> {
    return apiMethod<{ ok: true }>(
      id,
      "DELETE",
      `/tenant/mcp-servers/${encodeURIComponent(serverId)}`,
    );
  },
  test(id: Caller, serverId: string): Promise<CustomMcpTestResult> {
    return api<CustomMcpTestResult>(
      id,
      `/tenant/mcp-servers/${encodeURIComponent(serverId)}/test`,
      {},
    );
  },
  startOAuth(
    id: Caller,
    serverId: string,
    mode?: "auto" | "manual",
  ): Promise<{ authorizeUrl: string; callbackMode: "popup" | "manual" }> {
    return api<{ authorizeUrl: string; callbackMode: "popup" | "manual" }>(
      id,
      `/tenant/mcp-servers/${encodeURIComponent(serverId)}/oauth/start`,
      mode ? { mode } : {},
    );
  },
  completeOAuth(
    id: Caller,
    serverId: string,
    callbackUrl: string,
  ): Promise<{ ok: true; serverId: string; slug: string }> {
    return api<{ ok: true; serverId: string; slug: string }>(
      id,
      `/tenant/mcp-servers/${encodeURIComponent(serverId)}/oauth/complete`,
      { callbackUrl },
    );
  },
};

export type PrivatePlatform = "whatsapp" | "telegram" | "discord" | "whop";

export interface PrivateBotItem {
  id: string;
  workspaceId: string;
  platform: PrivatePlatform;
  name: string;
  enabled: boolean;
  configured: boolean;
  maskedPreview: string | null;
  akId: string;
  custSpaceId: string;
  waFrom: string;
  webhookPath: string;
  waWebhookUrl: string;
  waWebhookError: string;
  waAkFromEnv: boolean;
  waInstanceFromEnv: boolean;
  waInstance: string;
  companyId: string;
  whopUserId: string;
  strategy: string;
  qa: string;
  online: boolean;
  username: string;
  addUrl: string;
  statusHint: string;
  createdAt: string;
  updatedAt: string;
}

export interface PrivateWaDefaults {
  ak: boolean;
  instance: string;
}

export type PrivateReplySource = "ai" | "ai_edited" | "human";

export function formatPrivateReplySource(source?: PrivateReplySource | null): string {
  if (source === "ai") return "AI";
  if (source === "ai_edited") return "人工修改";
  return "人工";
}

export interface PrivateThreadSummary {
  id: string;
  botId: string;
  botName: string;
  platform: PrivatePlatform;
  externalTarget: string;
  senderName: string;
  senderHandle: string | null;
  senderAvatarUrl?: string | null;
  market: string | null;
  enabled: boolean;
  lastMessageText: string;
  lastMessageTextZh?: string | null;
  lastMessageDirection?: "inbound" | "outbound" | null;
  lastMessageReplySource?: PrivateReplySource | null;
  lastMessageAt: string;
  pendingCount: number;
  latestReason: string | null;
}

export interface PrivateMessageItem {
  id: string;
  tenantId: string;
  workspaceId: string;
  threadId: string;
  botId: string;
  platform: PrivatePlatform;
  direction: "inbound" | "outbound";
  senderRole: "customer" | "agent" | "human";
  replySource?: PrivateReplySource | null;
  senderName: string;
  externalMessageId: string | null;
  replyRef: string | null;
  text: string;
  textZh?: string | null;
  status: "new" | "pending_auth" | "replied" | "ignored" | "failed" | "sent";
  draftText: string | null;
  draftTextZh?: string | null;
  reason: string | null;
  confidence: number | null;
  agentName: string | null;
  tokenId: string | null;
  repliedMessageId: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  tokenStatus?: string | null;
  botName?: string;
  senderHandle?: string | null;
}

export interface PrivateThreadDetail {
  thread: {
    id: string;
    botId: string;
    platform: PrivatePlatform;
    externalTarget: string;
    senderName: string;
    senderHandle: string | null;
    senderAvatarUrl?: string | null;
    market: string | null;
    enabled: boolean;
    lastHumanSentAt: string | null;
    lastAutoSentAt: string | null;
    lastMessageAt: string;
    createdAt: string;
    updatedAt: string;
  };
  bot: PrivateBotItem | null;
  messages: PrivateMessageItem[];
}

export const privateApi = {
  listBots(
    id: Caller,
    workspaceId: string,
    opts?: { probe?: boolean },
  ): Promise<{
    bots: PrivateBotItem[];
    waDefaults: PrivateWaDefaults;
    autoReplyTask: TaskItem | null;
  }> {
    const qs = opts?.probe === false ? "?probe=0" : "";
    return api(id, `/workspaces/${encodeURIComponent(workspaceId)}/private/bots${qs}`);
  },
  upsertBot(
    id: Caller,
    workspaceId: string,
    input: {
      id?: string;
      platform: PrivatePlatform;
      name?: string;
      enabled?: boolean;
      token?: string;
      akId?: string;
      custSpaceId?: string;
      waFrom?: string;
      companyId?: string;
      whopUserId?: string;
      strategy?: string;
      qa?: string;
      publicOrigin?: string;
      autoEnableTask?: boolean;
    },
  ): Promise<{ bot: PrivateBotItem; autoReplyTask: TaskItem | null }> {
    return api(id, `/workspaces/${encodeURIComponent(workspaceId)}/private/bots`, input);
  },
  updateBot(
    id: Caller,
    workspaceId: string,
    botId: string,
    patch: {
      name?: string;
      enabled?: boolean;
      strategy?: string;
      qa?: string;
    },
  ): Promise<{ bot: PrivateBotItem }> {
    return apiMethod(
      id,
      "PATCH",
      `/workspaces/${encodeURIComponent(workspaceId)}/private/bots/${encodeURIComponent(botId)}`,
      patch,
    );
  },
  deleteBot(id: Caller, workspaceId: string, botId: string): Promise<{ ok: true }> {
    return apiMethod(
      id,
      "DELETE",
      `/workspaces/${encodeURIComponent(workspaceId)}/private/bots/${encodeURIComponent(botId)}`,
    );
  },
  syncWhatsAppWebhook(
    id: Caller,
    workspaceId: string,
    botId: string,
    publicOrigin: string,
  ): Promise<{ bot: PrivateBotItem }> {
    return api(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/private/bots/${encodeURIComponent(botId)}/wa-sync-webhook`,
      { publicOrigin },
    );
  },
  ensureAutoReplyTask(
    id: Caller,
    workspaceId: string,
    strategy?: string,
  ): Promise<{ task: TaskItem | null }> {
    return api(id, `/workspaces/${encodeURIComponent(workspaceId)}/private/task/ensure`, {
      ...(strategy ? { strategy } : {}),
    });
  },
  setAutoReply(
    id: Caller,
    workspaceId: string,
    enabled: boolean,
  ): Promise<{ ok: true; autoReplyEnabled: boolean; autoReplyTask: TaskItem | null }> {
    return apiMethod(
      id,
      "PUT",
      `/workspaces/${encodeURIComponent(workspaceId)}/private/auto-reply`,
      { enabled },
    );
  },
  listThreads(
    id: Caller,
    workspaceId: string,
    opts?: { status?: "all" | "pending" | "handled"; botId?: string },
  ): Promise<{
    threads: PrivateThreadSummary[];
    totalCount: number;
    pendingCount: number;
    autoReplyTask: TaskItem | null;
    autoReplyEnabled?: boolean;
  }> {
    const q = new URLSearchParams();
    if (opts?.status) q.set("status", opts.status);
    if (opts?.botId) q.set("botId", opts.botId);
    const qs = q.toString();
    return api(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/private/threads${qs ? `?${qs}` : ""}`,
    );
  },
  getThread(id: Caller, workspaceId: string, threadId: string): Promise<PrivateThreadDetail> {
    return api(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/private/threads/${encodeURIComponent(threadId)}`,
    );
  },
  batchMessages(
    id: Caller,
    workspaceId: string,
    messageIds: string[],
  ): Promise<{ items: PrivateMessageItem[] }> {
    return api(id, `/workspaces/${encodeURIComponent(workspaceId)}/private/messages/batch`, {
      messageIds,
    });
  },
  translateMessages(
    id: Caller,
    workspaceId: string,
    messageIds: string[],
  ): Promise<{ translations: Record<string, string> }> {
    return api(id, `/workspaces/${encodeURIComponent(workspaceId)}/private/messages/translate`, {
      messageIds,
    });
  },
  generateDraft(
    id: Caller,
    workspaceId: string,
    messageId: string,
  ): Promise<{ message: PrivateMessageItem | null }> {
    return api(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/private/messages/${encodeURIComponent(messageId)}/draft`,
      {},
    );
  },
  authorizeMessage(
    id: Caller,
    workspaceId: string,
    messageId: string,
    replyText?: string,
  ): Promise<{ ok: true; messageId: string; outboundMessageId?: string }> {
    return api(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/private/messages/${encodeURIComponent(messageId)}/authorize`,
      { ...(replyText !== undefined ? { replyText } : {}) },
    );
  },
  ignoreMessage(id: Caller, workspaceId: string, messageId: string): Promise<{ ok: true }> {
    return api(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/private/messages/${encodeURIComponent(messageId)}/ignore`,
      {},
    );
  },
  replyThread(
    id: Caller,
    workspaceId: string,
    threadId: string,
    text: string,
  ): Promise<{ ok: true; outboundMessageId: string }> {
    return api(
      id,
      `/workspaces/${encodeURIComponent(workspaceId)}/private/threads/${encodeURIComponent(threadId)}/reply`,
      { text },
    );
  },
  async fetchAvatarBlob(id: Caller, avatarPath: string): Promise<Blob | null> {
    const targetUrl = await cloudApiUrl(avatarPath);
    const res = await fetch(targetUrl, {
      method: "GET",
      headers: headers(id),
    });
    if (!res.ok || res.status === 204) return null;
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!ct.startsWith("image/")) return null;
    const blob = await res.blob();
    return blob.size > 0 ? blob : null;
  },
};
