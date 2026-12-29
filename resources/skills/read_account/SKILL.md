---

name: read_account
description: 读取社媒账号的真实档案、账号洞察、历史表现与近期作品——自己绑定的号走 LumiPath（支持多页翻页与互动汇总），对标公开号走 TikHub（支持 TikTok/IG/YouTube/X/抖音/B站/小红书）。当用户要「看我这个号的数据 / 查账号洞察 / 拉历史表现 / 查授权状态 / 看某博主画像」时使用。
---

# 读取账号信息与历史表现

拉取真实社媒账号档案、洞察与近期作品，绝不编造任何粉丝数、播放量或帖子列表。

## 执行步骤

1. **查看自己绑定的账号（洞察 / 历史表现）**：
   - 不知道 `connectionId` 时，先调 `mcp__lumi__list_connections` 列出当前工作区已绑定的账号。
   - 若要排查发布/回复异常，先调 `mcp__lumi__check_connection(connectionId=...)` 核查授权是否过期或账号是否受限。
   - 拉取档案、账号级洞察、互动汇总与近期作品：调 `mcp__lumi__read_account(connectionId=..., postsLimit=12, pages=1)`。
   - 需要查看更多历史帖子时，调大 `postsLimit`（上限 50）与 `pages`（上限 5，按 `nextCursor` 翻页）；若返回 `partial: true`，如实向用户说明已拉取的页数和翻页中断原因。
2. **查看未绑定的对标/竞品公开号**：
   - 调 `mcp__lumi__read_account(ref="https://www.tiktok.com/@competitor", postsLimit=12)`。
   - 支持平台：`tiktok`、`instagram`、`douyin`（返回档案 + 近期作品列表与互动汇总）；`youtube`、`x`、`bilibili`、`xhs`（仅返回公开档案与汇总指标，不含单条作品列表）。
   - 传裸 `@handle`、UID 或 `user_id` 时请同时传 `platform`；中文昵称无法直接定位，请让用户提供完整主页链接。

## 平台真实限制（如实说明，不当成 bug）

- **未绑定的 Facebook / LinkedIn 主页读不到**：公开接口不覆盖这两个平台，只有已绑定的号才能通过 `connectionId` 走 LumiPath 读取。
- **Facebook `/v1/posts`**：只返回视频帖（不含图文帖），按补数上限最多保留 12 条；单帖 `shares` 恒为空但含 `reach`。
- **单帖 insight 补数上限**：单连接限流 20 次/分钟，每次最多尝试补齐 12 条帖子的详细指标；补齐后仍为空的字段如实标「—」，不伪造成 0。
