import { contextBridge, ipcRenderer, webUtils } from "electron";

export interface GoogleSignInResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  account?: unknown;
}

export interface EmailCodeSendResult {
  ok: boolean;
  mode?: "login" | "signup";
  error?: string;
}

export interface HostStatus {
  activeTarget: "local" | "wsl";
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

export type UpdateStage =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "up-to-date"
  | "error"
  | "unsupported";

export interface UpdateStatus {
  stage: UpdateStage;
  currentVersion: string;
  latestVersion: string | null;
  progress: number | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  error: string | null;
  manualDownloadOnly: boolean;
  checkedAt: number | null;
}

export interface LumiDesktopBridge {
  readonly platform: NodeJS.Platform;
  getDaemonUrl(): Promise<string>;
  getHostStatus(): Promise<HostStatus>;
  switchHost(payload: { target: "local" | "wsl"; distro?: string | null }): Promise<HostStatus>;
  pickDirectory(): Promise<string | null>;
  pickFiles(): Promise<string[]>;
  pickDirectories(): Promise<string[]>;
  getPathForFile(file: File): string;
  revealInFolder(filePath: string): Promise<{ ok: boolean }>;
  openExternal(url: string): Promise<{ ok: boolean }>;
  signInWithGoogle(siteOrigin?: string): Promise<GoogleSignInResult>;
  cancelGoogleSignIn(): Promise<{ ok: boolean }>;
  sendEmailCode(payload: { siteOrigin?: string; email: string }): Promise<EmailCodeSendResult>;
  verifyEmailCode(payload: {
    siteOrigin?: string;
    email: string;
    code: string;
  }): Promise<GoogleSignInResult>;
  signOutLumiAccount(): Promise<{ ok: boolean }>;
  saveProviderSecret(payload: {
    provider: string;
    apiKey: string;
    baseUrl?: string;
    defaultModel?: string;
  }): Promise<{ ok: boolean }>;
  saveLumipathToken(token: string): Promise<{ ok: boolean }>;
  notify(payload: { title: string; body: string }): Promise<void>;
  setTheme(theme: "dark" | "light" | "system"): Promise<void>;
  getUpdateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  downloadUpdate(): Promise<UpdateStatus>;
  quitAndInstallUpdate(): Promise<{ ok: boolean; error?: string }>;
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void;
}

const bridge: LumiDesktopBridge = {
  platform: process.platform,
  getDaemonUrl: () => ipcRenderer.invoke("lumi:getDaemonUrl"),
  getHostStatus: () => ipcRenderer.invoke("lumi:getHostStatus"),
  switchHost: (payload) => ipcRenderer.invoke("lumi:switchHost", payload),
  pickDirectory: () => ipcRenderer.invoke("lumi:pickDirectory"),
  pickFiles: () => ipcRenderer.invoke("lumi:pickFiles"),
  pickDirectories: () => ipcRenderer.invoke("lumi:pickDirectories"),
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  revealInFolder: (filePath: string) => ipcRenderer.invoke("lumi:revealInFolder", filePath),
  openExternal: (url) => ipcRenderer.invoke("lumi:openExternal", url),
  signInWithGoogle: (siteOrigin) => ipcRenderer.invoke("lumi:signInWithGoogle", siteOrigin),
  cancelGoogleSignIn: () => ipcRenderer.invoke("lumi:cancelGoogleSignIn"),
  sendEmailCode: (payload) => ipcRenderer.invoke("lumi:sendEmailCode", payload),
  verifyEmailCode: (payload) => ipcRenderer.invoke("lumi:verifyEmailCode", payload),
  signOutLumiAccount: () => ipcRenderer.invoke("lumi:signOutLumiAccount"),
  saveProviderSecret: (payload) => ipcRenderer.invoke("lumi:saveProviderSecret", payload),
  saveLumipathToken: (token) => ipcRenderer.invoke("lumi:saveLumipathToken", token),
  notify: (payload) => ipcRenderer.invoke("lumi:notify", payload),
  setTheme: (theme) => ipcRenderer.invoke("lumi:setTheme", theme),
  getUpdateStatus: () => ipcRenderer.invoke("lumi:getUpdateStatus"),
  checkForUpdates: () => ipcRenderer.invoke("lumi:checkForUpdates"),
  downloadUpdate: () => ipcRenderer.invoke("lumi:downloadUpdate"),
  quitAndInstallUpdate: () => ipcRenderer.invoke("lumi:quitAndInstallUpdate"),
  onUpdateStatus: (callback) => {
    const listener = (_ev: Electron.IpcRendererEvent, status: UpdateStatus) => {
      callback(status);
    };
    ipcRenderer.on("lumi:updateStatus", listener);
    return () => {
      ipcRenderer.removeListener("lumi:updateStatus", listener);
    };
  },
};

contextBridge.exposeInMainWorld("lumiDesktop", bridge);
