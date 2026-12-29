---

name: publishing
description: 社媒发布前核对与签核提议规范。当用户要求「发这条帖子 / 安排定时发布 / 发到 IG、TikTok、YouTube、X、Pinterest 等账号」时必须遵循本规范。
---

# 社媒发布与签核铁律

**对外发布属于不可逆外发动作：Agent 只能提议生成待签核发布卡，严禁代签、严禁直接外发、严禁自动重发。**

## 必须按顺序执行的 4 步

1. **核对账号连接与平台能力**：
   - 确认目标账号 `connectionId`（不知则调 `mcp__lumi__list_connections`）。
   - 调 `mcp__lumi__check_connection(connectionId=...)` 确认授权未过期且账号健康；若异常直接拦下并告知用户。
   - 调 `mcp__lumi__platform_capability(platform=...)` 核对媒体支持与字数上限（如 Pinterest 标题与正文分传、Reddit 不用标签、IG 视频 ≤300MB/≤1920px、X 视频 ≤140 秒）。
2. **发布前合规体检**：
   - 调 `mcp__lumi__review_content` 扫描正文、标题、标签与披露要求。
   - 若 `hard_block = true`，必须先修复问题再提议，不得硬发。
3. **媒体规格超限时自动修复（在沙箱本机生成新素材，不改原素材）**：
   - 若核对或 `propose_publish` 预检拦截提示**封面规格超限**（体积 >2MB/20MB、尺寸超 1920×1080 或低于 360×360、格式不被接受）：直接在沙箱内通过 `$LUMI_GATEWAY_URL/files/<assetId>` 下载封面，用 Python Pillow 或 `ffmpeg` 压缩/转成合规 JPG 新封面，经 `$LUMI_GATEWAY_URL/files/upload` 上传并调 `save_image` 登记后，拿新素材 URL 传入 `coverUrl` 重新 `propose_publish`。
   - 若提示**信息流图片比例不合规**（如 9:16 发 IG/FB/LinkedIn 图文）：直接在沙箱内用 Pillow / `ffmpeg` 居中裁剪为 `4:5` 或 `1:1` 合规比例新图，上传并调 `save_image` 后重新 `propose_publish`。
   - 若提示**视频分辨率或体积超限**：直接在沙箱内用 `ffmpeg` 转成目标平台合规的 1080p 新视频（含 `-movflags +faststart`），上传并调 `save_video` 后重新 `propose_publish`；若提示**时长超限**，转码无效，先向用户说明需剪短的片段并用 `ffmpeg` 裁剪后再提卡。
4. **确认发布时机**：
   - 如果用户提到了具体发布时间（如「今晚 8 点」「明天上午」），必须把准确的 ISO-8601 时间填进 `scheduleAt`，不要留空变成立即发。
5. **交付待人工确认的发布清单（或提交平台签核卡）**：
   - 将核对通过的 `connectionId`、平台、标题、正文、标签、媒体、发布时间整理成清晰清单交由用户确认。
   - 若当前运行在已挂载平台签核工具的 `x-lumi-agent` 工作台环境中，则调用控制面提供的签核提议工具生成待签核发布卡；**同一素材发到多个平台/账号时，必须合并为单次 `propose_publish` 调用，把所有平台账号放进 `targets` 数组（可在各自 target 里覆盖标题、正文、标签、定时与平台 options），严禁按平台拆成多次调用**；在无签核服务的独立环境中，只交付核对清单，**绝不跳过签核直接外发或宣称已发布**。
