export type ViewId =
  | "new"
  | "chat"
  | "ops"
  | "data"
  | "sched"
  | "assets"
  | "accounts"
  | "settings"
  | "onboarding";

export type OpsTab = "publish" | "comments" | "dm" | "ads";

export interface ParsedRoute {
  view: ViewId;
  opsTab: OpsTab;
  convId: string | null;
  wsId: string | null;
}

const SIMPLE_VIEWS: Record<string, ViewId> = {
  "/": "new",
  "/new": "new",
  "/data": "data",
  "/sched": "sched",
  "/assets": "assets",
  "/accounts": "accounts",
  "/settings": "settings",
  "/onboarding": "onboarding",
};

function normalizePath(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed || trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "") || "/";
}

/** 解析浏览器 pathname + search 为应用内视图状态。未知路径回落到首页。 */
export function parseRoute(pathname: string, search = ""): ParsedRoute {
  const path = normalizePath(pathname);
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const rawWs = params.get("ws")?.trim() ?? "";
  const wsId = rawWs.length > 0 ? rawWs : null;

  if (Object.hasOwn(SIMPLE_VIEWS, path)) {
    return { view: SIMPLE_VIEWS[path] ?? "new", opsTab: "publish", convId: null, wsId };
  }

  if (path === "/ops" || path === "/ops/publish") {
    return { view: "ops", opsTab: "publish", convId: null, wsId };
  }
  if (path === "/ops/comments") {
    return { view: "ops", opsTab: "comments", convId: null, wsId };
  }
  if (path === "/ops/dm") {
    return { view: "ops", opsTab: "dm", convId: null, wsId };
  }
  if (path === "/ops/ads") {
    return { view: "ops", opsTab: "ads", convId: null, wsId };
  }

  if (path.startsWith("/chat/")) {
    const rawId = path.slice("/chat/".length);
    try {
      const convId = decodeURIComponent(rawId).trim();
      if (convId && !convId.includes("/")) {
        return { view: "chat", opsTab: "publish", convId, wsId };
      }
    } catch {
      /* 非法编码回落首页 */
    }
  }

  return { view: "new", opsTab: "publish", convId: null, wsId };
}

/** 将应用内视图状态序列化为浏览器 URL（pathname + 可选 ?ws=...）。 */
export function buildRouteUrl(state: {
  view: ViewId;
  opsTab?: OpsTab;
  convId?: string | null;
  wsId?: string | null;
}): string {
  let pathname = "/";
  switch (state.view) {
    case "new":
      pathname = "/";
      break;
    case "chat": {
      const trimmedConvId = state.convId?.trim();
      pathname = trimmedConvId ? `/chat/${encodeURIComponent(trimmedConvId)}` : "/";
      break;
    }
    case "ops":
      pathname =
        state.opsTab === "ads"
          ? "/ops/ads"
          : state.opsTab === "dm"
            ? "/ops/dm"
            : state.opsTab === "comments"
              ? "/ops/comments"
              : "/ops/publish";
      break;
    case "data":
      pathname = "/data";
      break;
    case "sched":
      pathname = "/sched";
      break;
    case "assets":
      pathname = "/assets";
      break;
    case "accounts":
      pathname = "/accounts";
      break;
    case "settings":
      pathname = "/settings";
      break;
    case "onboarding":
      pathname = "/onboarding";
      break;
  }

  const wsId = state.wsId?.trim();
  if (!wsId) return pathname;
  return `${pathname}?ws=${encodeURIComponent(wsId)}`;
}

export function readCurrentRoute(): ParsedRoute {
  if (typeof window === "undefined") {
    return { view: "new", opsTab: "publish", convId: null, wsId: null };
  }
  return parseRoute(window.location.pathname, window.location.search);
}
