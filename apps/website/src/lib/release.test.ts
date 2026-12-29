import { describe, expect, it } from "vitest";
import { detectPreferredPlatform, formatAssetSize, parseGitHubReleasePayload } from "./release.ts";

describe("desktop release parser", () => {
  it("parses multi-platform installers, SHA256SUMS, and rejects unsafe links", () => {
    const info = parseGitHubReleasePayload("oversea-mcn/x-lumi-agent-desktop", {
      tag_name: "v0.2.0",
      html_url: "https://github.com/oversea-mcn/x-lumi-agent-desktop/releases/tag/v0.2.0",
      published_at: "2026-12-29T12:00:00Z",
      body: "- 新增自动更新\n- 支持多运行时切换",
      assets: [
        {
          name: "Lumi-Desktop-0.2.0-win-x64-setup.exe",
          browser_download_url:
            "https://github.com/oversea-mcn/x-lumi-agent-desktop/releases/download/v0.2.0/Lumi-Desktop-0.2.0-win-x64-setup.exe",
          size: 112_000_000,
        },
        {
          name: "Lumi-Desktop-0.2.0-mac-arm64.dmg",
          browser_download_url:
            "https://github.com/oversea-mcn/x-lumi-agent-desktop/releases/download/v0.2.0/Lumi-Desktop-0.2.0-mac-arm64.dmg",
          size: 128_500_000,
        },
        {
          name: "Lumi-Desktop-0.2.0-linux-x64.AppImage",
          browser_download_url: "javascript:alert(1)",
          size: 100,
        },
        {
          name: "SHA256SUMS.txt",
          browser_download_url:
            "https://github.com/oversea-mcn/x-lumi-agent-desktop/releases/download/v0.2.0/SHA256SUMS.txt",
          size: 512,
        },
      ],
    });

    expect(info).not.toBeNull();
    expect(info?.version).toBe("0.2.0");
    expect(info?.assets.map((a) => a.key)).toEqual(["mac-arm64", "win-x64-setup"]);
    expect(info?.checksumUrl).toContain("SHA256SUMS.txt");
    expect(formatAssetSize(128_500_000)).toBe("122.5 MB");
  });

  it("detects preferred platform from userAgent", () => {
    expect(detectPreferredPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "win-x64-setup",
    );
    expect(detectPreferredPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe(
      "mac-arm64",
    );
    expect(detectPreferredPlatform("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux-x64");
  });
});
