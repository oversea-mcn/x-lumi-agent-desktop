import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    getVersion: () => "0.1.0",
  },
}));

import { buildWslDaemonScript } from "./daemon-manager.ts";

describe("WSL daemon launcher script", () => {
  it("exports host proxy BEFORE exec of packaged daemon.mjs and stages files onto WSL native ext4", () => {
    const script = buildWslDaemonScript({
      wslPort: 18710,
      bundlePathWsl:
        "/mnt/c/Users/test/AppData/Local/Programs/lumi-desktop/resources/daemon/daemon.mjs",
      skillsDirWsl: "/mnt/c/Users/test/AppData/Local/Programs/lumi-desktop/resources/skills",
      fallbackRepoWsl: "/mnt/c/Users/test/x-lumi-agent-desktop",
      hostProxy: "http://127.0.0.1:7890",
      buildId: "0.2.2-abc123",
    });

    const proxyExportIdx = script.indexOf('export HTTP_PROXY="$HOST_PROXY"');
    const stagedExecIdx = script.indexOf('exec "$NODE_BIN" "$STAGED_BUNDLE"');
    const logRedirectIdx = script.indexOf('exec >>"$LOG_FILE" 2>&1');

    expect(logRedirectIdx).toBeGreaterThan(-1);
    expect(proxyExportIdx).toBeGreaterThan(logRedirectIdx);
    expect(stagedExecIdx).toBeGreaterThan(proxyExportIdx);
    expect(script).toContain('export LUMI_DAEMON_BUILD_ID="0.2.2-abc123"');

    // 必须复制到 WSL 原生 ext4 目录再启动，不直接从 /mnt/c 执行
    expect(script).toContain('RUNTIME_DIR="$DATA_DIR/runtime"');
    expect(script).toContain('STAGED_BUNDLE="$RUNTIME_DIR/daemon.mjs"');
    expect(script).toContain('export LUMI_SKILLS_DIR="$RUNTIME_DIR/skills"');
    expect(script).toContain('NO_PROXY="localhost,127.0.0.1,::1"');
    // 超过 2MB 自动轮转日志，避免无限膨胀
    expect(script).toContain("2097152");
  });

  it("still sets NO_PROXY and log redirection when no host proxy is configured", () => {
    const script = buildWslDaemonScript({
      wslPort: 18710,
      bundlePathWsl: null,
      skillsDirWsl: null,
      fallbackRepoWsl: "/mnt/c/Users/test/x-lumi-agent-desktop",
      hostProxy: null,
    });

    expect(script).toContain('exec >>"$LOG_FILE" 2>&1');
    expect(script).toContain('export NO_PROXY="localhost,127.0.0.1,::1"');
    expect(script).not.toContain('export HTTP_PROXY="$HOST_PROXY"');
    expect(script).toContain('exec "$NODE_BIN" "$TSX_CLI" "$REPO_DIR/apps/daemon/src/main.ts"');
  });
});
