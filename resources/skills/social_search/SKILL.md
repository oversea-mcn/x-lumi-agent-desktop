---

name: social_search
description: 统一检索国内外公开社媒数据，支持 12 平台关键词搜索（含按点赞/最新与时间窗/地区筛选）、8 平台实时热榜（含 TikTok 官方热门视频榜）、公开账号画像与近作、以及单条爆款视频详情与高赞评论拆解；走 TikHub。当用户说「找对标 / 搜爆款视频 / 看 TikTok 热门榜 / 看平台热榜 / 拆解这条视频」时使用。只读，不发布、不回复、不改配置。
---

# 公开社媒检索、对标与爆款拆解

统一读取公开社媒的关键词检索结果、热门视频榜、对标账号与单条爆款详情。自有已绑定账号的数据与评论请走 `read_account` / `comments`，不要通过本技能绕行。

## 工具与用法

1. **关键词找爆款 / 对标视频**（12 平台）：
   - 调 `mcp__lumi__search_benchmark(platform=..., keyword=..., count=10, sortBy=..., publishTime=..., region=...)`
   - 找近期爆款视频推荐传 `sortBy="most_liked"`、`publishTime="week"`（或 `"month"`），TikTok 可传 `region="US"` 等 2 字母国家码。
   - 支持平台：`tiktok`、`douyin`、`youtube`、`instagram`、`x`（别名 `twitter`）、`threads`、`reddit`、`xhs`（别名 `小红书`）、`bilibili`（别名 `b站`）、`weibo`、`zhihu`、`kuaishou`。
2. **平台实时热榜 / TikTok 热门视频榜**（8 平台）：
   - 调 `mcp__lumi__fetch_trending(platform=..., count=20, region="US", period="day")`
   - 支持平台：`tiktok`（官方热门视频榜，含播放量、互动率、6 秒完播率，支持 `region` 和 `period`: `day`/`week`/`month`）、`youtube`、`reddit`、`douyin`、`weibo`、`zhihu`、`bilibili`、`kuaishou`。
3. **单条爆款视频深度拆解 + 高赞评论**：
   - 调 `mcp__lumi__inspect_post(ref=..., platform=可选, commentsLimit=15)`
   - 支持 TikTok / YouTube / Douyin / Instagram 视频链接或 ID，返回完整互动指标、文案/标签、作者信息以及高赞评论，方便拆解爆款钩子与观众痛点。
4. **公开对标账号画像与近作**：
   - 调 `mcp__lumi__read_account(ref=..., platform=可选, postsLimit=12)`，支持主页链接或 `@handle` / UID。

## 边界与真实限制

- **只读**：绝不执行发布、回复或修改策略等写操作。
- **Facebook / LinkedIn 公开数据不可用**：这两个平台的公开检索与竞品主页不在覆盖范围内，遇请求直接如实说明（已绑定账号可通过 `connectionId` 读自有数据）。
- **绝不编造**：接口报错、未配置密钥或返回为空时如实告知原因，不补造热榜条目或数据。
