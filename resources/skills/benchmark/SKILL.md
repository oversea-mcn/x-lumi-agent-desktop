---

name: benchmark
description: 调研国内外社媒对标账号、对标近期爆款作品与赛道热门内容，拆解爆款结构、钩子模式与可复用方向。当用户要「查对标号 / 看对标最近发了啥 / 竞品哪条爆了 / 搜赛道热门内容」时使用。
---

# 对标与竞品调研

使用真实公开数据拆解竞品账号、近期爆款与赛道热点，输出可执行的借鉴方案。

## 执行步骤

1. **拉取对标数据**：
   - 已知竞品主页链接或 `@handle`：调 `mcp__lumi__read_account(ref=..., platform=可选, postsLimit=12)` 获取档案与汇总指标；其中 `tiktok` / `instagram` / `douyin` 会返回近期作品列表（可按播放量挑出表现突出的爆款），`youtube` / `x` / `bilibili` / `xhs` 仅返回公开档案，找具体内容请配合 `search_benchmark`。
   - 按赛道关键词找热门内容：调 `mcp__lumi__search_benchmark(platform=..., keyword=..., count=10)`（支持 TikTok、YouTube、Instagram、X、Threads、Reddit、抖音、小红书、B站、微博、知乎、快手）。
   - 需要结合平台当下大盘热点时：调 `mcp__lumi__fetch_trending(platform=..., count=20)` 拉取实时热榜。
2. **结构化拆解**：
   - **高表现内容共性**：挑出真实数据突出的 3-5 条内容，拆解它们的开场钩子、选题切入点、时长/形式与标签用法。
   - **可复用打法**：结合本方品牌/账号定位，提炼 3 条可直接落地的借鉴动作（避免照抄）；如需直接改写口播脚本，可衔接 `reels_scripting`。
3. **如实报告缺口**：接口未配置密钥、限流或平台不支持（如未绑定 Facebook / LinkedIn）时直接说明，绝不编造竞品数据。
