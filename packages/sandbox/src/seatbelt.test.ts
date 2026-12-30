import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertPathWithinRoots,
  assertWindowsCommandAllowed,
  buildCleanChildEnv,
  buildSeatbeltProfile,
  runSandboxedShell,
} from "./seatbelt.ts";

describe("cross-platform sandbox", () => {
  const temps: string[] = [];

  afterEach(() => {
    for (const d of temps.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("generates macOS Seatbelt profile denying sensitive home dirs and external network", () => {
    const profile = buildSeatbeltProfile({
      workspaceDir: "/Users/alice/LumiWorkspaces/brand-a",
      homeDir: "/Users/alice",
    });
    expect(profile).toContain("(deny file-write*)");
    expect(profile).toContain(
      '(allow file-write* (subpath "/Users/alice/LumiWorkspaces/brand-a"))',
    );
    expect(profile).toContain('(deny file-read* file-write* (subpath "/Users/alice/.ssh"))');
    expect(profile).toContain(
      '(deny file-read* file-write* (subpath "/Users/alice/Library/Keychains"))',
    );
    expect(profile).toContain("(deny network-outbound)");
    expect(profile).toContain('(allow network-outbound (remote ip "localhost:*"))');
  });

  it("validates workspace path boundaries on both POSIX and Windows (case-insensitive drives)", () => {
    expect(assertPathWithinRoots("/work/ws/a/video.mp4", ["/work/ws"], "darwin")).toBe(
      "/work/ws/a/video.mp4",
    );
    expect(() =>
      assertPathWithinRoots("/work/ws/../../etc/passwd", ["/work/ws"], "darwin"),
    ).toThrow(/超出当前工作区授权范围/);

    expect(
      assertPathWithinRoots(
        "d:\\LumiWorkspaces\\BrandA\\clip.mp4",
        ["D:\\LumiWorkspaces\\BrandA"],
        "win32",
      ),
    ).toBe("d:\\LumiWorkspaces\\BrandA\\clip.mp4");
    expect(() =>
      assertPathWithinRoots(
        "D:\\LumiWorkspaces\\BrandA\\..\\..\\Windows\\System32\\cmd.exe",
        ["D:\\LumiWorkspaces\\BrandA"],
        "win32",
      ),
    ).toThrow(/超出当前工作区授权范围/);
  });

  it("blocks Windows credential harvesting commands and strips secrets from Windows child env", () => {
    expect(() => assertWindowsCommandAllowed("cmdkey /list")).toThrow(/Windows 安全策略/);
    expect(() => assertWindowsCommandAllowed("type C:\\Users\\bob\\.ssh\\id_rsa")).toThrow(
      /Windows 安全策略/,
    );
    expect(() =>
      assertWindowsCommandAllowed("ffmpeg -i clip.mp4 -c:v h264_nvenc out.mp4"),
    ).not.toThrow();

    const winEnv = buildCleanChildEnv("D:\\Lumi\\ws1", "win32", {
      PATH: "C:\\Windows\\System32",
      OPENAI_API_KEY: "sk-must-not-leak",
      LUMIPATH_API_TOKEN: "tok-must-not-leak",
    });
    expect(winEnv.OPENAI_API_KEY).toBeUndefined();
    expect(winEnv.LUMIPATH_API_TOKEN).toBeUndefined();
    expect(winEnv.USERPROFILE).toBe("D:\\Lumi\\ws1");
    expect(winEnv.APPDATA).toBe("D:\\Lumi\\ws1\\.lumi-tmp");
  });

  it("strips host secrets from real shell child environment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lumi-sb-"));
    temps.push(dir);
    process.env.TEST_SECRET_API_KEY = "sk-should-not-leak";
    try {
      const res = await runSandboxedShell({
        command: 'echo "KEY=$TEST_SECRET_API_KEY" && pwd',
        workspaceDir: dir,
      });
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain("KEY=\n");
      expect(res.stdout).not.toContain("sk-should-not-leak");
    } finally {
      delete process.env.TEST_SECRET_API_KEY;
    }
  });
});
