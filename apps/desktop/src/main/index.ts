import { execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  nativeTheme,
  net,
  powerMonitor,
  safeStorage,
  shell,
} from "electron";
import { DaemonHostManager, type HostTarget, resolveRepoRootFromMain } from "./daemon-manager.ts";
import { resolveExternalAuthUrl } from "./link-bridge.ts";
import { DesktopAutoUpdater } from "./updater.ts";

let activeOAuthCancel: (() => void) | null = null;
let hostManager: DaemonHostManager | null = null;
let autoUpdaterManager: DesktopAutoUpdater | null = null;

interface PersistedHostPreference {
  target: HostTarget;
  distro: string | null;
}

function hostPrefFilePath(): string {
  const dir = app.getPath("userData");
  mkdirSync(dir, { recursive: true });
  return join(dir, "host-pref.json");
}

function readHostPreference(): PersistedHostPreference {
  try {
    const file = hostPrefFilePath();
    if (!existsSync(file)) return { target: "local", distro: null };
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PersistedHostPreference>;
    return {
      target: parsed.target === "wsl" ? "wsl" : "local",
      distro: typeof parsed.distro === "string" && parsed.distro.trim() ? parsed.distro : null,
    };
  } catch {
    return { target: "local", distro: null };
  }
}

function writeHostPreference(pref: PersistedHostPreference): void {
  try {
    writeFileSync(hostPrefFilePath(), JSON.stringify(pref, null, 2), "utf8");
  } catch {
    // 忽略偏好写入异常
  }
}

// 确保 Electron 渲染层访问本机/WSL Loopback Daemon（127.0.0.1）永远不走用户 HTTP 代理
process.env.NO_PROXY = "localhost,127.0.0.1,::1";
process.env.no_proxy = "localhost,127.0.0.1,::1";
app.commandLine.appendSwitch("proxy-bypass-list", "localhost;127.0.0.1;[::1]");

/**
 * macOS 从 Finder / Spotlight 双击启动 `.app` 时不会继承 ~/.zshrc 的 PATH。
 * 参考 Orca：启动时补齐登录 Shell 的 PATH 及 Homebrew / nvm / Volta / Claude / Codex 目录，
 * 避免 Daemon 与外部 CLI 子进程报 `env: node: No such file or directory`。
 */
function hydrateMacLoginShellPath(): void {
  if (process.platform !== "darwin") return;
  const home = homedir();
  const candidates: string[] = [];

  try {
    const userShell = process.env.SHELL?.trim() || "/bin/zsh";
    const shellPath = execFileSync(userShell, ["-ilc", 'printf "%s" "$PATH"'], {
      timeout: 2500,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (shellPath) {
      candidates.push(...shellPath.split(":"));
    }
  } catch {
    // 登录 Shell 探测超时或受限时走已知目录兜底
  }

  candidates.push(
    ...(process.env.PATH ?? "").split(":"),
    join(home, ".local", "bin"),
    join(home, ".claude", "local", "bin"),
    join(home, ".codex", "bin"),
    join(home, ".gemini", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, "Library", "pnpm"),
    join(home, ".asdf", "shims"),
    join(home, ".local", "share", "mise", "shims"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  );

  const nvmDir = join(home, ".nvm", "versions", "node");
  if (existsSync(nvmDir)) {
    try {
      const versions = readdirSync(nvmDir).sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true }),
      );
      for (const ver of versions) {
        candidates.push(join(nvmDir, ver, "bin"));
      }
    } catch {
      // 忽略目录权限问题
    }
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const dir of candidates) {
    const clean = dir.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    deduped.push(clean);
  }
  process.env.PATH = deduped.join(":");
}

function resolveAppIconPath(): string | undefined {
  const filename = process.platform === "win32" ? "icon.ico" : "icon.png";
  const candidates = [
    join(__dirname, "../../resources", filename),
    join(app.getAppPath(), "resources", filename),
    join(process.resourcesPath, filename),
  ];
  return candidates.find((p) => existsSync(p));
}

interface EncryptedSecretsFile {
  providers: Record<string, string>;
  lumipathToken?: string;
  lumiCloudSession?: {
    siteOrigin: string;
    cookieHeaderEnc: string;
  };
}

function secretsFilePath(): string {
  return join(app.getPath("userData"), "secrets.enc.json");
}

function readEncryptedSecrets(): EncryptedSecretsFile {
  const file = secretsFilePath();
  if (!existsSync(file)) return { providers: {} };
  try {
    return JSON.parse(readFileSync(file, "utf8")) as EncryptedSecretsFile;
  } catch {
    return { providers: {} };
  }
}

function writeEncryptedSecrets(data: EncryptedSecretsFile): void {
  const file = secretsFilePath();
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

function encryptSecret(plain: string): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("当前系统密钥链不可用，拒绝明文落盘保存凭据");
  }
  return safeStorage.encryptString(plain).toString("base64");
}

function decryptSecret(encoded: string): string | undefined {
  if (!safeStorage.isEncryptionAvailable()) return undefined;
  try {
    return safeStorage.decryptString(Buffer.from(encoded, "base64"));
  } catch {
    return undefined;
  }
}

/** 将系统密钥链中加密保存的凭据与 Lumi 登录态同步到指定 Daemon（本机与 WSL Daemon 共享同一套加密凭据）。 */
async function hydrateDaemonSecretsTo(daemonUrl: string): Promise<void> {
  const saved = readEncryptedSecrets();
  for (const [provider, enc] of Object.entries(saved.providers)) {
    const apiKey = decryptSecret(enc);
    if (!apiKey) continue;
    await fetch(`${daemonUrl}/api/providers/${provider}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey }),
    }).catch(() => undefined);
  }
  if (saved.lumipathToken) {
    const token = decryptSecret(saved.lumipathToken);
    if (token) {
      await fetch(`${daemonUrl}/api/integrations/lumipath`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      }).catch(() => undefined);
    }
  }
  if (saved.lumiCloudSession) {
    const cookieHeader = decryptSecret(saved.lumiCloudSession.cookieHeaderEnc);
    if (cookieHeader) {
      await fetch(`${daemonUrl}/api/lumi-account/session`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          siteOrigin: saved.lumiCloudSession.siteOrigin,
          cookieHeader,
        }),
      }).catch(() => undefined);
    }
  }
}

async function persistAndSyncLumiSession(
  siteOrigin: string,
  cookieHeader: string,
): Promise<{ ok: boolean; account?: unknown; error?: string }> {
  const store = readEncryptedSecrets();
  store.lumiCloudSession = {
    siteOrigin,
    cookieHeaderEnc: encryptSecret(cookieHeader),
  };
  writeEncryptedSecrets(store);

  const targets = hostManager?.getAllLiveDaemonUrls() ?? ["http://127.0.0.1:18700"];
  let primaryOk = false;
  let primaryAccount: unknown = null;
  for (const url of targets) {
    try {
      const res = await fetch(`${url}/api/lumi-account/session`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ siteOrigin, cookieHeader }),
      });
      if (url === (hostManager?.getActiveDaemonUrl() ?? targets[0])) {
        primaryOk = res.ok;
        primaryAccount = await res.json().catch(() => null);
      }
    } catch {
      // 某个非活跃 Daemon 未就绪时忽略
    }
  }
  return { ok: primaryOk, account: primaryAccount, error: primaryOk ? undefined : "同步账号失败" };
}

function normalizeSiteOrigin(raw?: string): string {
  return raw === "https://staging.solomcn.com"
    ? "https://staging.solomcn.com"
    : "https://www.solomcn.com";
}

function extractSessionCookieHeader(headers: Headers): string | null {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const rawList =
    typeof withGetSetCookie.getSetCookie === "function"
      ? withGetSetCookie.getSetCookie()
      : headers.get("set-cookie")
        ? [headers.get("set-cookie") as string]
        : [];
  const pairs: string[] = [];
  for (const item of rawList) {
    const firstPart = item.split(";")[0]?.trim();
    if (!firstPart) continue;
    if (firstPart.startsWith("__Host-lumi_session=") || firstPart.startsWith("lumi_session=")) {
      pairs.push(firstPart);
    }
  }
  return pairs.length > 0 ? pairs.join("; ") : null;
}

function matchState(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function browserCallbackHtml(ok: boolean, message: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Lumi Desktop</title></head>
<body style="font-family:system-ui,sans-serif;background:#0d0f12;color:#e4e8f0;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
  <div style="text-align:center;padding:32px;border:1px solid #262b34;border-radius:16px;background:#14171c;max-width:360px">
    <div style="font-size:18px;font-weight:600;color:${ok ? "#34d399" : "#f87171"}">${ok ? "登录成功" : "登录未完成"}</div>
    <p style="font-size:13px;color:#9aa3b2;margin:10px 0 0">${message}</p>
  </div>
</body>
</html>`;
}

/**
 * RFC 8252 系统默认浏览器 Google OAuth：
 * 拉起本机 Chrome/Edge 完成 Google 授权，服务端通过 POST 回调到 127.0.0.1 临时端口完成登录交接。
 */
async function runGoogleSignInFlow(
  parentWin: BrowserWindow | null,
  rawOrigin: string,
): Promise<{ ok: boolean; cancelled?: boolean; error?: string; account?: unknown }> {
  activeOAuthCancel?.();
  const siteOrigin = rawOrigin.replace(/\/$/, "");
  const expectedState = randomBytes(24).toString("base64url");

  return new Promise((resolvePromise) => {
    let settled = false;
    let server: Server | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: {
      ok: boolean;
      cancelled?: boolean;
      error?: string;
      account?: unknown;
    }) => {
      if (settled) return;
      settled = true;
      activeOAuthCancel = null;
      if (timeoutId) clearTimeout(timeoutId);
      try {
        server?.close();
      } catch {
        // 忽略关闭异常
      }
      if (result.ok && parentWin && !parentWin.isDestroyed()) {
        if (parentWin.isMinimized()) parentWin.restore();
        parentWin.show();
        parentWin.focus();
      }
      resolvePromise(result);
    };

    activeOAuthCancel = () => finish({ ok: false, cancelled: true });

    server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (reqUrl.pathname !== "/auth/callback") {
        res.writeHead(404);
        res.end();
        return;
      }

      if (req.method === "GET") {
        const err = reqUrl.searchParams.get("error");
        const state = reqUrl.searchParams.get("state") ?? "";
        if (!matchState(state, expectedState)) {
          res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
          res.end(browserCallbackHtml(false, "登录状态校验失败，请重试"));
          return;
        }
        const msg = err === "google_cancelled" ? "已取消授权" : `登录失败（${err ?? "unknown"}）`;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(browserCallbackHtml(false, msg));
        finish({ ok: false, cancelled: err === "google_cancelled", error: msg });
        return;
      }

      if (req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          const state = params.get("state") ?? "";
          const token = params.get("token") ?? "";
          const cookieName = params.get("cookie_name") || "__Host-lumi_session";
          if (!matchState(state, expectedState) || !token) {
            res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
            res.end(browserCallbackHtml(false, "登录凭据校验失败，请重试"));
            finish({ ok: false, error: "登录凭据校验失败" });
            return;
          }

          void persistAndSyncLumiSession(siteOrigin, `${cookieName}=${token}`)
            .then((synced) => {
              res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
              res.end(
                browserCallbackHtml(
                  synced.ok,
                  synced.ok
                    ? "已同步到 Lumi 桌面端，可以关闭此页面。"
                    : (synced.error ?? "同步失败"),
                ),
              );
              finish(synced);
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              res.writeHead(500, { "content-type": "text/html; charset=utf-8" });
              res.end(browserCallbackHtml(false, msg));
              finish({ ok: false, error: msg });
            });
        });
        return;
      }

      res.writeHead(405);
      res.end();
    });

    server.on("error", (err) => {
      finish({ ok: false, error: `本地回调服务启动失败：${err.message}` });
    });

    server.listen(0, "127.0.0.1", () => {
      const port = (server?.address() as AddressInfo | null)?.port;
      if (!port) {
        finish({ ok: false, error: "无法分配本地回调端口" });
        return;
      }
      timeoutId = setTimeout(() => {
        finish({ ok: false, error: "浏览器登录超时，请重试" });
      }, 5 * 60_000);

      const startUrl = `${siteOrigin}/api/auth/google/start?desktop_port=${port}&desktop_state=${encodeURIComponent(expectedState)}`;
      void shell.openExternal(startUrl).catch((err) => {
        finish({ ok: false, error: err instanceof Error ? err.message : "无法打开系统浏览器" });
      });
    });
  });
}

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === "darwin";
  const isWin = process.platform === "win32";
  const win = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1024,
    minHeight: 680,
    title: "Lumi Desktop",
    icon: resolveAppIconPath(),
    backgroundColor: "#f7f7f7",
    titleBarStyle: isMac ? "hiddenInset" : isWin ? "hidden" : "default",
    trafficLightPosition: isMac ? { x: 14, y: 12 } : undefined,
    titleBarOverlay: isWin
      ? {
          color: "#ffffff",
          symbolColor: "#1d1e22",
          height: 44,
        }
      : undefined,
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(join(__dirname, "../renderer/index.html"));
  }
  return win;
}

function installMacApplicationMenu(): void {
  if (process.platform !== "darwin") return;
  const template: Electron.MenuItemConstructorOptions[] = [
    { role: "appMenu" },
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  hydrateMacLoginShellPath();
  installMacApplicationMenu();
  if (process.platform === "win32") {
    app.setAppUserModelId("com.solomcn.lumi.desktop");
  }

  hostManager = new DaemonHostManager(resolveRepoRootFromMain(__dirname), hydrateDaemonSecretsTo);
  const savedHostPref = readHostPreference();
  if (savedHostPref.target === "wsl" && process.platform === "win32") {
    // 重启后若上次停留在 WSL，主进程第一时间直接预拉起 WSL Daemon，避免窗口就绪后超时回退到 Windows
    void hostManager.switchHost("wsl", savedHostPref.distro).catch(() => undefined);
  }
  void hostManager.ensureLocalDaemon();

  autoUpdaterManager = new DesktopAutoUpdater({
    onBeforeQuitInstall: () => hostManager?.shutdown(),
    repoSlug: process.env.LUMI_GITHUB_REPO,
  });
  autoUpdaterManager.start();

  ipcMain.handle("lumi:getUpdateStatus", () => autoUpdaterManager?.getStatus());
  ipcMain.handle("lumi:checkForUpdates", () => autoUpdaterManager?.checkForUpdates());
  ipcMain.handle("lumi:downloadUpdate", () => autoUpdaterManager?.downloadUpdate());
  ipcMain.handle("lumi:quitAndInstallUpdate", () => autoUpdaterManager?.quitAndInstall());

  ipcMain.handle(
    "lumi:getDaemonUrl",
    async () => (await hostManager?.resolveLiveDaemonUrl()) ?? "http://127.0.0.1:18700",
  );

  ipcMain.handle("lumi:getHostStatus", async () => {
    if (!hostManager) throw new Error("hostManager 未初始化");
    return hostManager.getStatus();
  });

  ipcMain.handle(
    "lumi:switchHost",
    async (_ev, payload: { target: HostTarget; distro?: string | null }) => {
      if (!hostManager) throw new Error("hostManager 未初始化");
      const status = await hostManager.switchHost(payload.target, payload.distro);
      writeHostPreference({ target: status.activeTarget, distro: status.activeDistro });
      return status;
    },
  );

  ipcMain.handle("lumi:pickDirectory", async () => {
    const res = await dialog.showOpenDialog({
      properties: ["openDirectory", "createDirectory"],
      title: "选择品牌工作区本地素材目录",
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

  ipcMain.handle("lumi:pickFiles", async () => {
    const res = await dialog.showOpenDialog({
      properties: ["openFile", "multiSelections"],
      title: "选择本地文件",
    });
    if (res.canceled) return [];
    return res.filePaths;
  });

  ipcMain.handle("lumi:pickDirectories", async () => {
    const res = await dialog.showOpenDialog({
      properties: ["openDirectory", "multiSelections"],
      title: "选择本地文件夹",
    });
    if (res.canceled) return [];
    return res.filePaths;
  });

  ipcMain.handle("lumi:revealInFolder", (_ev, rawPath: string) => {
    const p = rawPath.trim();
    if (!p) return { ok: false };
    let target = p;
    if (process.platform === "win32") {
      const mntMatch = /^\/mnt\/([a-zA-Z])\/(.*)$/.exec(p);
      if (mntMatch?.[1] && mntMatch[2] !== undefined) {
        target = `${mntMatch[1].toUpperCase()}:\\${mntMatch[2].replace(/\//g, "\\")}`;
      }
    }
    shell.showItemInFolder(target);
    return { ok: true };
  });

  ipcMain.handle("lumi:openExternal", async (_ev, rawUrl: string) => {
    const savedOrigin = readEncryptedSecrets().lumiCloudSession?.siteOrigin;
    const targetUrl = resolveExternalAuthUrl(rawUrl, savedOrigin);
    await shell.openExternal(targetUrl);
    return { ok: true };
  });

  ipcMain.handle("lumi:signInWithGoogle", async (ev, siteOrigin?: string) => {
    const parent = BrowserWindow.fromWebContents(ev.sender);
    return runGoogleSignInFlow(parent, normalizeSiteOrigin(siteOrigin));
  });

  ipcMain.handle("lumi:cancelGoogleSignIn", () => {
    activeOAuthCancel?.();
    return { ok: true };
  });

  ipcMain.handle(
    "lumi:sendEmailCode",
    async (_ev, payload: { siteOrigin?: string; email: string }) => {
      const siteOrigin = normalizeSiteOrigin(payload.siteOrigin);
      try {
        const res = await net.fetch(`${siteOrigin}/api/auth/email/send-code`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            origin: siteOrigin,
          },
          body: JSON.stringify({ email: payload.email.trim() }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          mode?: "login" | "signup";
          error?: string;
        };
        if (!res.ok) {
          return { ok: false, error: data.error ?? `发送失败 (${res.status})` };
        }
        return { ok: true, mode: data.mode };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "网络请求失败" };
      }
    },
  );

  ipcMain.handle(
    "lumi:verifyEmailCode",
    async (_ev, payload: { siteOrigin?: string; email: string; code: string }) => {
      const siteOrigin = normalizeSiteOrigin(payload.siteOrigin);
      try {
        const res = await net.fetch(`${siteOrigin}/api/auth/email/verify`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            origin: siteOrigin,
          },
          body: JSON.stringify({
            email: payload.email.trim(),
            code: payload.code.trim(),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          return { ok: false, error: data.error ?? `验证失败 (${res.status})` };
        }
        const cookieHeader = extractSessionCookieHeader(res.headers);
        if (!cookieHeader) {
          return { ok: false, error: "未获取到登录凭据" };
        }
        return await persistAndSyncLumiSession(siteOrigin, cookieHeader);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "网络请求失败" };
      }
    },
  );

  ipcMain.handle("lumi:signOutLumiAccount", async () => {
    const store = readEncryptedSecrets();
    delete store.lumiCloudSession;
    writeEncryptedSecrets(store);
    const urls = hostManager?.getAllLiveDaemonUrls() ?? ["http://127.0.0.1:18700"];
    await Promise.all(
      urls.map((u) =>
        fetch(`${u}/api/lumi-account/session`, { method: "DELETE" }).catch(() => undefined),
      ),
    );
    return { ok: true };
  });

  ipcMain.handle(
    "lumi:saveProviderSecret",
    async (
      _ev,
      payload: { provider: string; apiKey: string; baseUrl?: string; defaultModel?: string },
    ) => {
      const store = readEncryptedSecrets();
      if (payload.apiKey.trim()) {
        store.providers[payload.provider] = encryptSecret(payload.apiKey.trim());
      } else {
        delete store.providers[payload.provider];
      }
      writeEncryptedSecrets(store);

      const urls = hostManager?.getAllLiveDaemonUrls() ?? ["http://127.0.0.1:18700"];
      const results = await Promise.all(
        urls.map((u) =>
          fetch(`${u}/api/providers/${payload.provider}`, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              apiKey: payload.apiKey,
              baseUrl: payload.baseUrl,
              defaultModel: payload.defaultModel,
            }),
          })
            .then((r) => r.ok)
            .catch(() => false),
        ),
      );
      return { ok: results.some(Boolean) };
    },
  );

  ipcMain.handle("lumi:saveLumipathToken", async (_ev, token: string) => {
    const store = readEncryptedSecrets();
    if (token.trim()) {
      store.lumipathToken = encryptSecret(token.trim());
    } else {
      delete store.lumipathToken;
    }
    writeEncryptedSecrets(store);

    const urls = hostManager?.getAllLiveDaemonUrls() ?? ["http://127.0.0.1:18700"];
    const results = await Promise.all(
      urls.map((u) =>
        fetch(`${u}/api/integrations/lumipath`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        })
          .then((r) => r.ok)
          .catch(() => false),
      ),
    );
    return { ok: results.some(Boolean) };
  });

  ipcMain.handle("lumi:notify", (_ev, payload: { title: string; body: string }) => {
    if (Notification.isSupported()) {
      new Notification({ title: payload.title, body: payload.body }).show();
    }
  });

  ipcMain.handle("lumi:setTheme", (ev, theme: "dark" | "light" | "system") => {
    nativeTheme.themeSource = theme;
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win) return;
    const isDark = theme === "dark" || (theme === "system" && nativeTheme.shouldUseDarkColors);
    win.setBackgroundColor(isDark ? "#141518" : "#f7f7f7");
    if (process.platform === "win32") {
      win.setTitleBarOverlay({
        color: isDark ? "#1c1d21" : "#ffffff",
        symbolColor: isDark ? "#eceef2" : "#1d1e22",
        height: 44,
      });
    }
  });

  // Windows 睡眠 / macOS 合盖唤醒后先确保活跃 Daemon（含 WSL）在线并同步凭据，再安全回收执行中断的签核单（绝不自动重试）
  powerMonitor.on("resume", () => {
    void (async () => {
      await hostManager?.ensureActiveDaemon();
      const urls = hostManager?.getAllLiveDaemonUrls() ?? ["http://127.0.0.1:18700"];
      for (const u of urls) {
        void fetch(`${u}/api/system/power-resume`, { method: "POST" }).catch(() => undefined);
      }
    })();
  });

  createMainWindow();

  app.on("activate", () => {
    void hostManager?.ensureActiveDaemon();
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  autoUpdaterManager?.stop();
  hostManager?.shutdown();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
