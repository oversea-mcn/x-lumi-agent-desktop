import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "0.1.0",
  },
  BrowserWindow: {
    getAllWindows: () => [],
  },
}));

vi.mock("electron-updater", () => ({
  autoUpdater: {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    on: vi.fn(),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
  },
}));

import {
  buildGitHubReleaseUrl,
  isMacUnsignedSignatureError,
  isWindowsPortableBuild,
  normalizeReleaseNotes,
  parseGitHubRepoFromUpdateYml,
} from "./updater.ts";

describe("desktop auto-updater helpers", () => {
  it("parses owner/repo from packaged app-update.yml", () => {
    const sample = `
provider: github
owner: oversea-mcn
repo: x-lumi-agent-desktop
updaterCacheDirName: lumi-desktop-updater
`;
    expect(parseGitHubRepoFromUpdateYml(sample)).toBe("oversea-mcn/x-lumi-agent-desktop");
    expect(parseGitHubRepoFromUpdateYml("provider: generic\nurl: https://example.com")).toBe(
      undefined,
    );
  });

  it("builds valid GitHub release URLs and strips HTML from release notes", () => {
    expect(buildGitHubReleaseUrl("oversea-mcn/x-lumi-agent-desktop", "0.2.0")).toBe(
      "https://github.com/oversea-mcn/x-lumi-agent-desktop/releases/tag/v0.2.0",
    );
    expect(buildGitHubReleaseUrl("oversea-mcn/x-lumi-agent-desktop", null)).toBe(
      "https://github.com/oversea-mcn/x-lumi-agent-desktop/releases/latest",
    );
    expect(buildGitHubReleaseUrl("invalid slug", "0.2.0")).toBeNull();
    expect(normalizeReleaseNotes("<p>新增<b>自动更新</b></p>")).toBe("新增 自动更新");
  });

  it("detects macOS unsigned Squirrel signature errors for graceful manual fallback", () => {
    expect(
      isMacUnsignedSignatureError("Code signature at URL file:///... did not pass validation"),
    ).toBe(true);
    expect(
      isMacUnsignedSignatureError("Could not get code signature for running application"),
    ).toBe(true);
    expect(isMacUnsignedSignatureError("net::ERR_CONNECTION_TIMED_OUT")).toBe(false);
  });

  it("detects Windows Portable builds via PORTABLE_EXECUTABLE_DIR", () => {
    expect(isWindowsPortableBuild("win32", { PORTABLE_EXECUTABLE_DIR: "C:\\Tools\\Lumi" })).toBe(
      true,
    );
    expect(isWindowsPortableBuild("win32", {})).toBe(false);
    expect(isWindowsPortableBuild("darwin", { PORTABLE_EXECUTABLE_DIR: "/Applications" })).toBe(
      false,
    );
  });
});
