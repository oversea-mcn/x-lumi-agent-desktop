# Lumi Desktop 架构设计方案（macOS · Pi · ACP · BYOK）

> **定位**：面向海外社媒运营 / 出海增长的 **macOS 原生多 Agent 桌面工作台**（纯垂直 Lumi）。  
> **核心理念**：Local-First + 榨干 Apple Silicon 本机算力 + 个人 BYOK 零门槛起步 + 保留现有 Lumi 安全与签核铁律。

---

## 1. 总体进程架构

借鉴 Orca 的三层安全边界，并将**后台守护进程（Local Daemon）与桌面窗口解耦**——关闭或重启主窗口不打断视频转码、长回合 Agent 和定时巡检，也为未来接入手机/飞书远程审批留好接口。

```mermaid
flowchart TB
  subgraph UI["Electron Renderer (Vite + React + assistant-ui)"]
    Sidebar["品牌工作区 & 多 Agent 工位树"]
    Chat["对话 / 签核卡 / 视频与素材预览"]
    Inbox["全局待签核收件箱 & 本机资源面板"]
  end

  subgraph Main["Electron Main Process (macOS 原生宿主)"]
    Win["窗口 / 系统托盘 / 原生通知 / 自动更新"]
    Keychain["safeStorage (macOS Keychain 加密)"]
    Lifecycle["拉起 & 守护 Local Daemon"]
  end

  subgraph Daemon["Lumi Local Daemon (独立 Node.js 进程 · 127.0.0.1 / Unix Socket)"]
    API["Hono REST + SSE / WS 网关"]
    Store["SQLite (better-sqlite3 WAL + FTS5 + sqlite-vec)"]
    Approvals["签核卡状态机 & 幂等执行器 (绝不自动重试)"]
    SecretProxy["本地密钥代理 (密钥只在这里解密转发)"]
    EngineMgr["LumiAgentEngine 调度器 (多工作区并发)"]
  end

  subgraph Engines["双引擎执行层"]
    Pi["内置默认引擎: @earendil-works/pi-agent-core + pi-ai"]
    ACP["外挂 CLI 引擎: ACP Adapter (Claude Code / Codex / Gemini)"]
  end

  subgraph LocalCompute["macOS 本机算力与受控工具层 (经本地 MCP 注入)"]
    Sandbox["macOS sandbox-exec (Seatbelt 目录白名单 Bash/FS)"]
    Media["local-media: FFmpeg (VideoToolbox硬编) + mlx-whisper"]
    Browser["local-browser: 按账号隔离 Chrome Profile + Playwright/CDP"]
    SaaS["business-mcp: LumiPath OpenAPI / 社媒发布 / 评论 / 广告"]
  end

  UI <-->|"Typed IPC (窗口/文件选择器/原生菜单)"| Main
  UI <-->|"HTTP + SSE (会话/流式事件/steer/签核)"| API
  Main --> Lifecycle --> Daemon
  Keychain -.->|"启动注入内存, 不落明文文件"| SecretProxy
  EngineMgr --> Pi
  EngineMgr --> ACP
  Pi -->|"短效本地 Token (127.0.0.1)"| SecretProxy
  Pi --> LocalCompute
  ACP -->|"透传本地 MCP Server"| LocalCompute
  SaaS -->|"通过 SecretProxy 补凭据"| SecretProxy
```

---

## 2. 双引擎核心设计

### 2.1 统一引擎契约（`LumiAgentEngine`）

所有业务编排、事件流、UI 渲染和签核拦截只认这一套协议，底层可无缝切换内置 Pi 引擎或外挂 CLI 引擎：

```ts
export type EngineKind = "pi" | "acp-claude" | "acp-codex" | "acp-gemini";

export interface EngineRunInput {
  runId: string;
  workspaceId: string;
  sessionId: string;
  workspaceDir: string; // 用户授权的本地品牌目录
  prompt: string;
  attachments?: LocalAttachment[]; // 本地视频/图片/文档路径
  model?: ModelSelection; // BYOK 提供商 + 模型 ID
  mcpServers: LocalMcpEndpoint[]; // 统一注入 Lumi 本地 MCP
  abortSignal: AbortSignal;
}

export interface LumiAgentEngine {
  readonly kind: EngineKind;
  startTurn(input: EngineRunInput, onEvent: (ev: LumiRunEvent) => void): Promise<TurnResult>;
  /** 运行中随时插嘴纠偏 (Pi 原生支持; ACP 视能力降级为 interrupt + prompt) */
  steer?(runId: string, message: string): Promise<void>;
  /** 当前回合结束后自动接着跑下一条指令 */
  followUp?(runId: string, message: string): Promise<void>;
  cancel(runId: string): Promise<void>;
}
```

### 2.2 内置默认引擎：`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`

> [!IMPORTANT]
> npm 包名务必使用最新官方命名空间 **`@earendil-works/pi-agent-core`** 与 **`@earendil-works/pi-ai`**（旧 `@mariozechner/*` 已废弃）。

针对 Lumi 垂直场景，重点用透 Pi 的 5 个原生原语：

1. **多提供商 BYOK 路由（`pi-ai`）**
   - 直接原生适配四大 Wire 协议：Anthropic Messages、OpenAI Completions、OpenAI Responses、Google GenAI。
   - 开箱覆盖：OpenRouter、Anthropic、OpenAI、Google Gemini、DeepSeek、硅基流动/百炼（OpenAI-Compatible）、本地 **Ollama / MLX-LM**。
   - **混合模型路由**：同一工作区允许配置 `primaryModel`（规划/文案，如 Claude/DeepSeek/Gemini）与 `fastLocalModel`（摘要/分类/初筛，如本地 MLX/Qwen），由子任务工具自动路由，大幅省 BYOK 费用。
2. **运行中纠偏与排队（`steer` / `followUp`）**
   - Agent 正在批量剪辑视频或抓竞品时，用户在聊天框直接发新要求，调用 `agent.steer(...)` 在工具间隙无缝转向；需要连续布置任务时走 `agent.followUp(...)`。
3. **媒体上下文动态瘦身（`transformContext`）**
   - 社媒运营经常让模型看视频抽帧、封面图、网页截图，极易撑爆上下文与 BYOK 账单。
   - 在 `transformContext` 钩子中（不修改落盘历史）：自动将 **N 轮之前的旧图片 Base64** 替换为文字占位描述 + 本地文件路径（需要时模型可再读），单回合可省 50%+ 输入 Token。
4. **不可逆外发硬拦截（`beforeToolCall`）**
   - 所有外发类工具（`propose_publish`、`reply_comment`、高危广告改动）在 `beforeToolCall` 拦截：
     - 预检并冻结载荷 → 写入 SQLite `approvals` 表（`status = 'pending'`）→ 推送签核卡事件 + macOS 原生系统通知 → 返回拦截结果并按需 `terminate: true` 结束当前自动循环。
   - 签字执行完全由 Local Daemon 的确定性 TS 代码完成，Agent 永不接触真实发布凭据。
5. **极薄 MCP 桥接（`@modelcontextprotocol/sdk`）**
   - `pi-agent-core` 刻意不内置 MCP，我们在 `packages/engine-pi/src/mcp-bridge.ts` 写约 100 行适配器：连接 Daemon 内置 MCP（`local-media` / `local-browser` / `lumipath` / 用户自定义 MCP），将其动态转为 Pi 的 `AgentTool` 列表。
6. **分支式会话树（Branching）**
   - 利用 Pi 的树形会话结构，支持在任意一轮对话点击「从此分叉」，对同一条原始视频素材并行测试不同脚本风格或平台改编版本。

### 2.3 外挂 CLI 引擎：`AcpEngineAdapter`（一套代码通吃三大 CLI）

不打包任何第三方 CLI 二进制（零商业条款与签名公证风险），启动时自动探测用户 macOS `$PATH` 中已安装的 CLI：

- **Gemini CLI**：直接拉起 `gemini --acp`
- **Claude Code**：通过标准适配层 `@agentclientprotocol/claude-agent-acp` 桥接
- **Codex CLI**：通过标准适配层 `@agentclientprotocol/codex-acp` 桥接

关键集成点：

- **零额外 API 费**：复用用户本机已登录的 Claude Pro/Max、ChatGPT Plus、Gemini 订阅。
- **能力与安全统一**：把 Lumi 的本地 MCP（媒体/浏览器/LumiPath）注入给 ACP 会话；ACP 发出的 `session/request_permission` 直接映射成 Lumi 桌面端授权交互卡片；外发动作依然只给 `propose_*` 提议工具，由 Lumi Daemon 签核卡兜底。

---

## 3. macOS（Apple Silicon）本机算力引擎（垂直杀手锏）

这是桌面版相比 SaaS 版拉开 10 倍体验与成本差距的核心，全部以本地 MCP / 工具形式同时提供给 Pi 和外挂 CLI：

| 工具模块              | 核心能力                                                                                                  | 压榨的 macOS 本机资源                                                                                             |
| :-------------------- | :-------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| **`local-media`**     | 挂载用户本地素材盘/剪映目录；智能抽帧供多模态理解；批量剪辑、裁剪 9:16/16:9、烧录字幕、压制导出、封面合成 | **FFmpeg (`h264_videotoolbox` / `hevc_videotoolbox`)** 硬件编解码 + Apple Silicon 统一内存 + 本地 SSD 零上传带宽  |
| **`local-audio`**     | 视频自动提取音轨、高精度多语种字幕生成（SRT/逐字时间戳）、BGM 混音                                        | **`mlx-whisper`**（Apple Silicon GPU/Metal 加速，10 分钟视频几秒出字幕，完全免费）                                |
| **`local-browser`**   | 竞品账号调研、社媒趋势抓取、评论区采集、表单半自动填写；桌面端右侧提供“实时画中画 + 一键接管”             | 按品牌/账号隔离的持久化 Chromium `userDataDir` + **Playwright / CDP** + 用户本机真实住宅/办公网络（大幅降低风控） |
| **`local-knowledge`** | 品牌手册、过往爆款脚本、产品卖点、素材标签语义检索                                                        | **SQLite FTS5 + `sqlite-vec`** + 本地 Embedding（零云端向量库成本，数据 100% 留本地）                             |
| **`local-watcher`**   | 监听本地「待发布/待剪辑」文件夹 + 本地 Cron 巡检评论/数据日报，自动产出签核卡并弹 macOS 通知              | 常驻菜单栏托盘 Daemon + `chokidar` / FSEvents                                                                     |

> [!TIP]
> **依赖分发策略（零门槛体验）**：
> - **FFmpeg**：随 `.dmg` 内置轻量精简版 Apple Silicon 静态二进制（约 30MB），开箱即用。
> - **`mlx-whisper` / Ollama / 浏览器**：在「本机能力中心」提供一键检测与引导安装状态灯，不强塞进 2GB 安装包里。

---

## 4. 安全边界与 Lumi 铁律（桌面端适配版）

即便跑在个人电脑上，以下 3 条红线绝不退让：

### 4.1 密钥零下发（防 Prompt Injection 偷 Key）

- 用户填入的 OpenRouter / OpenAI / Anthropic / LumiPath / 社媒 Token 全部经 Electron `safeStorage`（底层 **macOS Keychain**）加密存储。
- Agent 子进程和 Bash 环境**永远拿不到任何真实密钥**。
- 所有需要凭据的请求（LLM 调用、LumiPath 发布、外部 API）统一走 Daemon 内的 `SecretProxy`，Agent 仅持有本次回合有效的短效随机 Token。

### 4.2 macOS 原生轻沙箱（`sandbox-exec` Seatbelt）

不要求运营用户装 Docker。Agent 调用 `bash` 工具时，默认包裹在 macOS `sandbox-exec` 策略中：

- **文件写入**：仅允许当前 `workspaceDir` 及临时目录 `/tmp/lumi-<ws>`。
- **文件读取**：显式拒绝 `~/.ssh`、`~/.aws`、`~/.gnupg`、`~/Library/Keychains`、`~/Library/Application Support/Google/Chrome`（默认个人浏览器目录）等敏感路径。
- **网络策略**：默认只放行 `127.0.0.1`（本地 Daemon / Ollama）及必要的只读域名；受控业务外发必须走 MCP。
- 允许用户在工作区设置中显式添加额外的“授权素材目录”（只读或读写）。

### 4.3 不可逆外发人签 + 休眠唤醒绝不自动重试

- 直接复用现有 `x-lumi-agent` 签核状态机（`apps/control/src/approvals/state-machine.ts`）的全部状态迁移与乐观锁逻辑。
- **Mac 合盖休眠特别防护**：Daemon 启动或收到 Electron `powerMonitor` `resume` 事件时，任何卡在 `executing` 状态的发布单**只做状态查询/标记待人工确认，绝不自动重新发起 POST 发布**，杜绝重复发视频。

---

## 5. 本地数据层（SQLite + Drizzle）

用 `better-sqlite3`（WAL 模式）替代 Postgres + Redis，数据全部存在 `~/Library/Application Support/Lumi/lumi.db`（支持一键导出备份）：

| 表名                 | 职责                            | 说明                                                                                                                              |
| :------------------- | :------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces`         | 品牌/项目工作区                 | `id`, `name`, `root_dir`, `extra_mount_dirs_json`, `default_engine`, `default_model_json`, `chrome_profile_dir`                   |
| `sessions`           | 对话会话（支持树形分支）        | `id`, `workspace_id`, `engine_kind`, `external_session_id` (ACP 续聊用), `parent_session_id`, `branch_node_id`, `transcript_path` |
| `runs`               | 回合运行记录                    | `id`, `session_id`, `status`, `engine_kind`, `token_usage_json`, `cost_usd`, `started_at`, `ended_at`                             |
| `run_events`         | 回合事件流（替代 Redis Stream） | `seq` (自增主键，支持 `Last-Event-ID` 断线续读), `run_id`, `type`, `payload_json`, `created_at`                                   |
| `approvals`          | 签核卡（冻结载荷 + 乐观锁）     | 直接对齐现有 `approvals` 表结构：`status`, `version`, `idempotency_key`, `frozen_payload_json`, `signed_at`                       |
| `assets`             | 本地素材索引                    | `id`, `workspace_id`, `local_path`, `sha256`, `kind`, `duration_ms`, `transcript_text`, `tags_json`, `embedding_vec`              |
| `tasks` & `watchers` | 定时任务与本地目录监听          | 复用 `packages/task` 语义，纯本地触发                                                                                             |
| `provider_configs`   | BYOK 提供商配置                 | 模型预设、Base URL、Key 引用 ID（密文存在 Keychain / `safeStorage`）                                                              |

---

## 6. 新项目仓库结构与现有代码复用清单

建议新建独立仓库 `lumi-desktop`（`pnpm` Monorepo + Biome + Vitest + Electron Vite）：

```text
lumi-desktop/
├── apps/
│   ├── desktop/                  # electron-vite (Main + Preload + Renderer)
│   │   ├── src/main/             # 窗口、托盘、Keychain、Daemon 守护、powerMonitor
│   │   ├── src/preload/          # 严格 contextIsolation 类型化 IPC 桥
│   │   └── src/renderer/         # React + Vite + assistant-ui + Lumipath Design System
│   └── daemon/                   # 独立 Node.js 守护进程 (Hono + SQLite + Engine 调度)
├── packages/
│   ├── shared/                   # RunEvent 协议、ID、通用类型
│   ├── db/                       # Drizzle SQLite Schema + 自动迁移
│   ├── approvals/                # 直接复用 x-lumi-agent 签核状态机与幂等执行器
│   ├── engine-core/              # LumiAgentEngine 统一接口 & 会话控制器
│   ├── engine-pi/                # @earendil-works/pi-agent-core + pi-ai + MCP 桥 + 媒体裁剪
│   ├── engine-acp/               # 统一 ACP 客户端 (Claude Code / Codex / Gemini CLI)
│   ├── sandbox-macos/            # macOS sandbox-exec Seatbelt 策略生成器与受控 Bash
│   ├── tools-media/              # FFmpeg (VideoToolbox) + mlx-whisper + 抽帧/素材索引
│   ├── tools-browser/            # 持久化 Chrome Profile 管理 + Playwright/CDP
│   └── tools-lumi/               # LumiPath OpenAPI / 社媒发布 / 评论 / 广告适配
└── resources/
    ├── skills/                   # Lumi 内置垂直运营 SKILL.md 套件
    └── bin/darwin-arm64/         # 内置精简 FFmpeg 静态二进制
```

### 从现有 `x-lumi-agent` 直接复用的高价值资产

- **直接平移**：签核状态机（`state-machine.ts`）、`packages/tool`、`packages/token`、`packages/task`（换 SQLite Store）、`apps/web` 的设计 Token 与签核卡/产物 UI 组件、LumiPath API 客户端与内置 `plugins/lumi` Skills。
- **彻底抛弃**：多租户鉴权、ECS/ACS/KMS 部署脚本、Postgres 权限脚本、Redis 锁与集群路由、云端沙箱镜像。

---

## 7. 分阶段落地路线（MVP → 完整体）

### M1：垂直桌面骨架 + Pi BYOK 闭环（约 2 周）

- [ ] 初始化 `lumi-desktop` 仓（`electron-vite` + `apps/daemon` + SQLite 自动迁移）
- [ ] 实现 `packages/engine-pi`（接入 `@earendil-works/pi-agent-core` + `pi-ai` + MCP 桥接 + `steer`/`followUp` + `transformContext` 图片瘦身）
- [ ] 实现 `packages/sandbox-macos`（`sandbox-exec` 目录白名单 Bash + 文件工具）
- [ ] 完成 BYOK 设置页（OpenRouter / Anthropic / OpenAI / Gemini / DeepSeek / Ollama，密钥走 macOS Keychain）
- [ ] 迁入多品牌工作区侧边栏、对话流、签核卡 UI 与系统托盘/原生通知

### M2：Apple Silicon 本地算力 + 外挂 CLI（约 3 周）

- [ ] 落地 `tools-media`（本地素材目录挂载 + FFmpeg VideoToolbox 剪辑抽帧 + `mlx-whisper` 字幕）
- [ ] 落地 `tools-browser`（按账号隔离 Chrome Profile + Playwright/CDP + 人工接管预览）
- [ ] 落地 `packages/engine-acp`（自动探测并挂载本机 Claude Code / Codex / Gemini CLI，支持工作区一键切换引擎）
- [ ] 接入 LumiPath 真实发布/评论 API 与全局「待签核收件箱」

### M3：自动化运营 + 分发打磨（按需）

- [ ] `local-watcher`（监听本地待发布文件夹自动出签核卡 + 定时数据/评论巡检）
- [ ] `local-knowledge`（SQLite FTS5 + `sqlite-vec` 本地品牌知识库）
- [ ] macOS `.dmg` 打包、Apple Developer 签名公证、`electron-updater` 自动更新
- [ ] （可选商业化）接入 `solomcn.com` 云端登录 / 额度托管 / 手机或飞书远程审批桥接
