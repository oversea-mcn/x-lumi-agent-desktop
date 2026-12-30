import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { parseAcpSessionUpdate } from "./acp-engine.ts";
import { AcpJsonRpcPeer } from "./acp-peer.ts";
import { decodeWslExeOutput, detectInstalledCliEngines, windowsPathToWsl } from "./detect.ts";

it.skipIf(process.platform !== "darwin")(
  "skips a broken Codex launcher and finds a working CLI on PATH or in ChatGPT.app",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "lumi-codex-detect-"));
    const broken = join(home, ".nvm", "versions", "node", "v22.22.2", "bin");
    const healthy = join(home, "bin");
    const bundled = join(
      home,
      "Applications",
      "ChatGPT.app",
      "Contents",
      "Resources",
      "codex-cli",
      "CodexCLI.app",
      "Contents",
      "MacOS",
    );
    const versionScript =
      "#!/bin/sh\n[ \"$1\" = --version ] || exit 1\nprintf 'codex-cli 0.180.0\\n'\n";
    try {
      for (const dir of [broken, healthy, bundled]) mkdirSync(dir, { recursive: true });
      writeFileSync(join(broken, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      writeFileSync(join(healthy, "codex"), versionScript, { mode: 0o755 });
      writeFileSync(join(bundled, "codex"), versionScript, { mode: 0o755 });
      vi.stubEnv("HOME", home);
      vi.stubEnv("PATH", [broken, healthy, "/usr/bin", "/bin"].join(delimiter));

      const detectCodex = async () =>
        (await detectInstalledCliEngines({ refresh: true })).find(
          (engine) => engine.kind === "acp-codex",
        );
      expect(await detectCodex()).toMatchObject({
        available: true,
        resolvedPath: join(healthy, "codex"),
      });

      rmSync(join(healthy, "codex"));
      expect(await detectCodex()).toMatchObject({
        available: true,
        resolvedPath: join(bundled, "codex"),
      });
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { force: true, recursive: true });
    }
  },
);

describe("AcpJsonRpcPeer (Orca-style ACP stdio JSON-RPC)", () => {
  it("handles bidirectional initialize, notifications, and permission requests", async () => {
    const agentOut = new PassThrough();
    const agentIn = new PassThrough();
    const receivedNotifications: Array<{ method: string; params: unknown }> = [];

    const peer = new AcpJsonRpcPeer(agentOut, agentIn, {
      onNotification: (method, params) => receivedNotifications.push({ method, params }),
      onRequest: (method) => {
        if (method === "session/request_permission") {
          return { outcome: { outcome: "selected", optionId: "allow_once" } };
        }
        return {};
      },
    });

    const sentByClient: string[] = [];
    agentIn.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      sentByClient.push(text);
      for (const line of text.split("\n").filter(Boolean)) {
        const msg = JSON.parse(line) as { id?: number; method?: string };
        if (msg.method === "initialize" && msg.id) {
          agentOut.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })}\n`,
          );
        }
      }
    });

    const initRes = await peer.request<{ protocolVersion: number }>("initialize", {
      protocolVersion: 1,
    });
    expect(initRes.protocolVersion).toBe(1);

    // 模拟 Agent 推送 session/update 通知与反向请求
    agentOut.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "s1",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } },
        },
      })}\n`,
    );
    agentOut.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: "perm-1",
        method: "session/request_permission",
        params: { options: [{ optionId: "allow_once", kind: "allow_once" }] },
      })}\n`,
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(receivedNotifications).toHaveLength(1);
    expect(parseAcpSessionUpdate(receivedNotifications[0]?.params)?.textDelta).toBe("你好");
    expect(
      parseAcpSessionUpdate({
        sessionId: "s1",
        update: { sessionUpdate: "usage_update", used: 25600, size: 512000 },
      }),
    ).toEqual({ usageUsed: 25600, usageSize: 512000 });
    expect(sentByClient.join("")).toContain('"id":"perm-1"');
    expect(sentByClient.join("")).toContain('"optionId":"allow_once"');

    peer.close();
  });
});

describe("WSL helpers", () => {
  it("converts Windows drive/UNC paths and decodes UTF-16LE/UTF-8 wsl output", () => {
    expect(windowsPathToWsl("C:\\Users\\alice\\Videos\\BrandA")).toBe(
      "/mnt/c/Users/alice/Videos/BrandA",
    );
    expect(windowsPathToWsl("\\\\wsl.localhost\\Ubuntu\\home\\alice\\proj")).toBe(
      "/home/alice/proj",
    );
    expect(decodeWslExeOutput(Buffer.from("Ubuntu\r\n", "utf16le"))).toBe("Ubuntu\r\n");
    expect(decodeWslExeOutput(Buffer.from("Ubuntu\n", "utf8"))).toBe("Ubuntu\n");
  });
});
