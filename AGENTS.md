# x-lumi-agent-desktop

Lumi Desktop：面向海外社媒运营的 **Windows & macOS** 本地优先多 Agent 桌面工作台。
基于 Electron + Local Daemon（Hono + `node:sqlite`）+ `@earendil-works/pi-agent-core`（内置 Pi 运行时）+ 外挂本机 CLI（Claude Code / Codex / Antigravity 反重力 / Gemini CLI）。

## 常用命令

```bash
pnpm install
pnpm dev:all                          # 同时启动本地守护进程 (127.0.0.1:18700) + Electron 桌面端
pnpm dev:daemon                       # 仅启动本地守护进程
pnpm dev                              # 仅启动 Electron 桌面端
pnpm lint                             # biome check
pnpm typecheck                        # 各包 tsc
pnpm test                             # vitest
pnpm --filter @lumi-desktop/desktop build  # 构建 Electron Main / Preload / Renderer
```

## 架构目录

- `apps/daemon` — 本地后台守护进程（Hono REST + SSE、SQLite、签核状态机、密钥代理、引擎调度）
- `apps/desktop` — Electron 应用（`electron-vite`：Main / Preload / Renderer UI）
- `packages/shared` — 通用类型、ID、RunEvent 协议、BYOK 提供商定义
- `packages/db` — SQLite（Node 22 内置 `node:sqlite` WAL 模式 + 自动建表）
- `packages/approvals` — 不可逆外发签核卡状态机（乐观锁、冻结载荷、绝不自动重试）
- `packages/sandbox` — 跨平台受控沙箱（macOS `sandbox-exec` Seatbelt / Windows 受限 PowerShell + 命令凭据前检 + 环境变量零密钥剥离）
- `packages/engine-core` — 统一 `LumiAgentEngine` 契约接口
- `packages/engine-pi` — `@earendil-works/pi-agent-core` + `pi-ai` 内置引擎（含 `steer` / `followUp` / 媒体上下文瘦身 / `beforeToolCall` 签核拦截 / MCP 桥接）
- `packages/engine-acp` — 外挂本机 CLI 探测与 ACP（Agent Client Protocol）适配层
- `packages/tools-media` — 本地素材目录扫描、FFprobe/FFmpeg（Apple Silicon VideoToolbox 硬件加速）工具封装

## 铁律

1. **密钥零下发**：BYOK Key 与社媒凭据只存于 Electron `safeStorage`（Windows DPAPI / macOS Keychain）与 Daemon 内存代理，绝不注入给 Agent 子进程环境变量。
2. **不可逆外发必须人签 + 绝不自动重试**：外发工具在 `beforeToolCall` 拦截并落库 `approvals` 冻结载荷；Windows 睡眠或 macOS 合盖唤醒后对 `executing` 态只做标记与人工确认，绝不自动重发。
3. **文件系统最小权限**：Agent 工具仅能访问工作区 `rootDir` 及显式授权的附加目录；macOS 经 `sandbox-exec`、Windows 经命令凭据前检与隔离 `USERPROFILE/APPDATA` 阻断敏感凭据路径。
4. **不伪造成功**：未配置发布连接或外部能力时如实报错，不编假数据、假成功。
5. **色彩 Token 规范**：UI 沿用 Lumipath Design System Token（`--harbor` / `--tide` / `--beacon` / `--surface`），不写死色值。
6. **UI 文案极简（禁废话）**：
   - **能不写就不写**：标题与按钮已表达清楚的地方，不加副标题、解释段落、安全背书条或操作说明书。
   - **严禁说明书腔**：禁止出现「新用户会…老用户会…」「无需连接即可…」「无论选择哪个运行时都…」「点右上角刷新就能…」这类凑字数或过度解释的句子。
   - **严格控字**：页面/弹窗标题 ≤ 8 字，按钮 ≤ 6 字，空状态 ≤ 12 字（必要时只给一个动作按钮）。
   - **零技术黑话**：面向社媒运营，主路径不出现 BYOK、FFmpeg、DPAPI、ACP、Base URL、Token 等实现词。
