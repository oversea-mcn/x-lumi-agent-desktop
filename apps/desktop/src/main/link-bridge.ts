const LUMIPATH_LINK_OPEN_RE =
  /^https:\/\/app\.lumipath\.cn\/api\/link\/(?:social|ads)\/open\/[A-Za-z0-9_-]{16,200}$/;

/**
 * 将 LumiPath 社媒/广告授权直链包装为经 Lumi 工作台域名（staging/www.solomcn.com）
 * 转发的 `/api/auth/link-bridge` 地址。
 * LumiPath 强制校验 HTTP Referer 匹配签发工作台域名，桌面端直接 `shell.openExternal`
 * 打开时无 Referer 会被 403 拒绝；经工作台域名中转可让系统浏览器自动附带正确 Referer。
 */
export function resolveExternalAuthUrl(rawUrl: string, siteOrigin?: string | null): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("仅支持打开 http/https 链接");
  }
  const normalized = parsed.toString();
  if (!LUMIPATH_LINK_OPEN_RE.test(normalized)) {
    return normalized;
  }
  const origin =
    siteOrigin === "https://staging.solomcn.com"
      ? "https://staging.solomcn.com"
      : "https://www.solomcn.com";
  return `${origin}/api/auth/link-bridge?target=${encodeURIComponent(normalized)}`;
}
