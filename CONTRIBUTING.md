# Contributing to Lumi Desktop

欢迎提交 Issue 和 Pull Request。

## 开发环境

- Node.js >= 22
- pnpm >= 10

```bash
pnpm install
pnpm dev:all
```

## 提交前检查

提 PR 前请确保以下命令全部通过：

```bash
pnpm format
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## 开发守则

1. **严禁自动重发**：所有对外发布和评论回复操作必须经由人工签核状态机（带 `version` 乐观锁与幂等键），失败只能由人工确认重试。
2. **凭据零暴露**：API Key 与登录 Cookie 仅存于操作系统钥匙串或 Daemon 内存，不得写入日志、不得返回前端或传给 Agent 沙箱。
3. **不伪造状态**：后端不支持的能力直接报错或如实隐藏，不编造假数据或假成功。
4. **单测同步**：涉及状态机、权限隔离、路径白名单或 Bug 修复时，请补充对应的 Vitest 测试用例。
