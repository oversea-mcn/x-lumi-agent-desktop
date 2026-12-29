# Lumi Desktop

Lumi Desktop 是面向海外社媒 AI 运营的跨平台桌面端应用（macOS / Windows / Linux），结合**本机算力**与 **Lumi 云端协作能力**：大体积视频素材、FFmpeg 剪辑、Agent 产物与发布签核留在本地，品牌空间、社媒/广告账号与品牌知识库同步云端。

## 核心特性

- **多引擎 Agent 运行时**：内置 Pi SDK（支持 OpenRouter / DeepSeek / OpenAI 兼容协议）并原生挂载本机 CLI 引擎（Antigravity `agy` / Claude Code / Codex / Gemini CLI），支持实时模型切换、Effort 档位与上下文占用指示。
- **Windows + WSL 双宿主托管**：Electron 主进程原生托管 Windows 本机与 WSL 发行版后台服务，一键切换执行环境。
- **本地优先的素材与产物**：视频、图片、字幕直接扫描并流式预览本地文件夹，不提前上传 OSS；只有人工点击「签字发布」时才执行外发。
- **全套海外运营工作台**：对齐 Lumi 云端界面，集成空间引导（Onboarding）、品牌知识库与账号人设、社媒/广告账号授权、发布排期与签核、评论与自动回复规则、广告投放、数据看板、定时任务与空间设置。
- **安全边界**：凭据仅通过操作系统钥匙串（macOS Keychain / Windows DPAPI）加密保存；不可逆外发强制人工签核、绝不自动重试。

## 下载安装

访问官方下载页 **[download.solomcn.com](https://download.solomcn.com)**（自动识别当前系统），或直接前往 GitHub [Releases](../../releases) 页面下载对应平台的安装包：

| 平台                  | 文件                                          | 说明              |
| --------------------- | --------------------------------------------- | ----------------- |
| macOS (Apple Silicon) | `Lumi-Desktop-<version>-mac-arm64.dmg`        | M1 / M2 / M3 / M4 |
| macOS (Intel)         | `Lumi-Desktop-<version>-mac-x64.dmg`          | Intel Mac         |
| Windows (64-bit)      | `Lumi-Desktop-<version>-win-x64-setup.exe`    | 安装向导版        |
| Windows (Portable)    | `Lumi-Desktop-<version>-win-x64-portable.exe` | 免安装绿色版      |
| Linux (x64)           | `Lumi-Desktop-<version>-linux-x64.AppImage`   | 通用 AppImage     |

每次发版均附带 `SHA256SUMS.txt` 校验文件，以及供内置自动更新器读取的 `latest.yml` / `latest-mac.yml` / `latest-linux.yml` 与 `.blockmap` 差量包。

### 应用内自动更新

- 基于 `electron-updater` + GitHub Releases 自动分发，支持后台静默检查（启动后 8 秒与每 4 小时）、后台差量下载，并在左侧栏底部提示「一键重启并更新」（重启前先优雅关闭本机/WSL Daemon，且不会打断正在运行的 Agent 任务）。
- 左下角个人菜单中可随时点击「检查更新」查看当前版本号与最新版本状态。
- macOS 开源未签名安装包遇到系统签名限制时，会自动优雅降级为「前往 GitHub 下载」按钮。

## 本地开发

环境要求：**Node.js >= 22**（使用内置 `node:sqlite`）与 **pnpm 10+**。

```bash
pnpm install
pnpm dev:all          # 同时启动本机 Daemon (18700) 与 Electron 桌面端
```

常用验证与打包命令：

```bash
pnpm lint             # Biome 代码规范与格式化检查
pnpm typecheck        # 全仓 TypeScript 类型检查
pnpm test             # Vitest 单元测试
pnpm build            # 构建单文件 Daemon bundle + Electron 渲染与主进程
pnpm package:dir      # 本地试打未压缩目录包（验证打包配置）
pnpm package:mac      # 打包 macOS DMG / ZIP（需在 macOS 上运行）
pnpm package:win      # 打包 Windows NSIS / Portable
pnpm package:linux    # 打包 Linux AppImage
```

## 发版与打 Tag 流程

项目已配置 GitHub Actions 自动发版（[`.github/workflows/release.yml`](.github/workflows/release.yml)）：

```bash
# 1. 更新版本号并自动打 annotated tag（支持预览：pnpm release 0.1.0 --dry-run）
pnpm release 0.1.0

# 2. 推送提交与 Tag 到 GitHub，自动触发三平台打包与 Release 发布
git push origin main --follow-tags
```

- 正式版本：`v0.1.0` → 发布正式 Release
- 预发布版本：`v0.2.0-beta.1` → 自动标记为 Pre-release
- 也可在 GitHub Actions 页面手动触发 `Release` 工作流，直接从工作流 Artifacts 下载构建产物。

### 可选代码签名 Secrets（仓库 Settings → Secrets）

未配置签名凭据时，流水线仍会正常构建未签名安装包；配置后将自动启用正式签名与公证：

- macOS：`CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`
- Windows：`WIN_CSC_LINK`、`WIN_CSC_KEY_PASSWORD`

## 架构概览

```text
apps/
  desktop/          # Electron 主进程、Preload、React 19 + Tailwind v4 渲染进程
  daemon/           # 本机 Hono + node:sqlite 后台服务（发版时由 esbuild 打为单文件内置）
  website/          # 官方下载页（download.solomcn.com，经 GitHub Pages 自动部署）
packages/
  shared/           # 共享协议、Zod schema 与事件类型
  db/               # SQLite 持久化层
  approvals/        # 发布签核状态机（乐观锁、禁止自动重试）
  engine-core/      # Agent 引擎抽象
  engine-pi/        # Pi SDK 引擎
  engine-acp/       # 持久化 ACP CLI 引擎（Antigravity / Claude / Codex / Gemini）
  sandbox/          # 路径白名单与沙箱工具
  tools-lumi/       # 合规体检、平台能力与内置运营技能加载器
  tools-media/      # 本机素材扫描与 FFmpeg/ffprobe 媒体处理
resources/skills/   # 内置海外社媒运营技能手册
```

## 开源协议

基于 [MIT License](LICENSE) 开源。贡献指南请见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全漏洞请遵循 [SECURITY.md](SECURITY.md) 上报。
