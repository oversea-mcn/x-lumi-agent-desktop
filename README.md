<div align="center">
  <img src="apps/desktop/resources/icon.png" alt="Lumi Desktop" width="84" height="84" />
  <h1>Lumi Desktop</h1>
  <p>面向海外社媒运营的跨平台 AI 桌面工作台</p>

  <p>
    <a href="https://download.solomcn.com">
      <img src="https://img.shields.io/badge/Download-download.solomcn.com-2563eb?style=flat-square" alt="Download" />
    </a>
    <a href="https://github.com/oversea-mcn/x-lumi-agent-desktop/releases">
      <img src="https://img.shields.io/github/v/release/oversea-mcn/x-lumi-agent-desktop?include_prereleases&style=flat-square" alt="Release" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT License" />
    </a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-555?style=flat-square" alt="Platforms" />
  </p>

  <p>
    <a href="https://download.solomcn.com">官方下载</a> ·
    <a href="https://github.com/oversea-mcn/x-lumi-agent-desktop/releases">历史版本</a> ·
    <a href="CONTRIBUTING.md">参与贡献</a> ·
    <a href="SECURITY.md">安全说明</a>
  </p>
</div>

---

## 产品简介

**Lumi Desktop** 是一款专为海外社媒运营打造的 AI 桌面客户端，覆盖从素材整理、选题策划、视频理解、多平台文案改写，到排期发布、评论互动与数据复盘的完整工作流。

你可以直接在电脑上打开本地素材目录，通过对话让 AI 查看视频与图片内容、生成符合 TikTok / Instagram / X / YouTube / Facebook 等平台调性的发布方案，并在人工确认后一键发布或定时排期。

## 核心功能

- **本地素材直接协作**：绑定任意本地文件夹，直接预览视频、图片与文档；在对话中支持 `@` 引用素材、账号与知识文档，也支持直接拖拽或粘贴本地文件与文件夹。
- **多 Agent 自由切换**：在同一个对话界面中自由切换内置模型与本机已安装的 AI 助手（Claude Code、Codex、Antigravity、Gemini CLI），支持按任务选择合适的模型与思考深度。
- **内置 20+ 社媒运营技能**：输入 `/` 即可调用专业运营流程，涵盖账号诊断（`/account_analyze`）、竞品对标（`/benchmark`）、短视频脚本（`/reels_scripting`）、多平台适配（`/platform_adapter`）、图文轮播（`/carousel`）、发布检查（`/publishing`）等。
- **人工确认再发布**：所有外发与评论回复都会先生成「待签核卡片」，你可以直接核对或修改标题、正文、封面和发布时间，只有点击确认后才会真正发出。
- **定时任务自动化**：支持配置周期性 AI 任务（如每日热点监测、定时内容草稿、数据巡检），运行结果自动通知并沉淀为历史记录。
- **一站式运营工作台**：集成了多品牌空间管理、社媒账号管理、发布日历、资产库、数据看板与工作区设置，无需在多个工具间来回切换。

## 下载安装

前往 **[download.solomcn.com](https://download.solomcn.com)** 自动匹配你的系统下载，或直接从 [GitHub Releases](https://github.com/oversea-mcn/x-lumi-agent-desktop/releases) 获取安装包：

| 平台        | 安装包                                        | 适用设备                           |
| ----------- | --------------------------------------------- | ---------------------------------- |
| **macOS**   | `Lumi-Desktop-<version>-mac-arm64.dmg`        | Apple Silicon（M1 / M2 / M3 / M4） |
| **macOS**   | `Lumi-Desktop-<version>-mac-x64.dmg`          | Intel Mac                          |
| **Windows** | `Lumi-Desktop-<version>-win-x64-setup.exe`    | Windows 10 / 11（64 位安装版）     |
| **Windows** | `Lumi-Desktop-<version>-win-x64-portable.exe` | Windows 10 / 11（免安装便携版）    |
| **Linux**   | `Lumi-Desktop-<version>-linux-x64.AppImage`   | 主流 Linux 发行版（x64）           |

> 应用内置自动更新，检测到新版本后会在侧栏底部提示一键更新。

## 快速开始（本地开发）

### 环境要求

- [Node.js](https://nodejs.org/) >= 22
- [pnpm](https://pnpm.io/) >= 9

### 启动项目

```bash
# 克隆仓库
git clone https://github.com/oversea-mcn/x-lumi-agent-desktop.git
cd x-lumi-agent-desktop

# 安装依赖
pnpm install

# 同时启动后台服务与 Electron 桌面端
pnpm dev:all
```

### 常用命令

```bash
pnpm lint             # 代码规范检查（Biome）
pnpm format           # 自动格式化代码
pnpm typecheck        # 全仓 TypeScript 类型检查
pnpm test             # 运行单元测试（Vitest）
pnpm build            # 构建后台服务与桌面端
pnpm package:mac      # 打包 macOS 安装包
pnpm package:win      # 打包 Windows 安装包
pnpm package:linux    # 打包 Linux 安装包
```

## 项目结构

```text
apps/
  desktop/          # Electron 桌面端（主进程、Preload 与 React 界面）
  daemon/           # 本地后台服务（会话、任务调度、媒体与代理接口）
  website/          # 官方下载页
packages/
  shared/           # 通用类型定义与事件协议
  db/               # 本地 SQLite 数据存储
  approvals/        # 发布签核状态机
  engine-core/      # Agent 运行时统一接口
  engine-pi/        # 内置模型运行时
  engine-acp/       # 外部本机 CLI 运行时适配
  sandbox/          # 文件访问与命令安全边界
  tools-lumi/       # 平台规范、合规校验与运营技能加载
  tools-media/      # 本地媒体扫描与视频处理工具
resources/
  skills/           # 内置社媒运营技能手册
```

## 参与贡献

欢迎通过 Issue 反馈问题或提交 Pull Request 一起改进 Lumi Desktop。提交代码前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 安全与隐私

- API Key 与账号凭据均通过系统级加密存储保管，不会明文写入工作区或传递给子进程。
- 如发现安全漏洞，请遵循 [SECURITY.md](SECURITY.md) 中的方式负责任地报告。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
