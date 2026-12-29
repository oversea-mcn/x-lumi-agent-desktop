---

name: review
description: 发布前对文案做确定性合规扫描——敏感/违禁词、诱导/诈骗正则、PII、平台字数硬上限、话题标签规范、AI/广告披露。当用户要「审核这条 / 发布前体检 / 合规检查 / 能不能发」时使用。
---

# 发布前合规审核（确定性扫描）

调用 `mcp__lumi__review_content` 对待发内容做确定性合规扫描（纯本地规则与词表，不依赖外部模型或 Python）。

## 执行步骤

1. 收集待审字段：`platform`（必填）、`body`（必填），以及可选的 `title`、`hashtags`、`transcript`（视频口播）、`onscreen_text`（屏幕字幕）、`ai_generated_media`、`is_ad`、`unsourced_numbers`。
2. 调用 `mcp__lumi__review_content`。
3. 结合语境解读结果并呈现给用户：
   - **`hard_block = true`**（命中高危词或存在未溯源数字）：明确提示不可直接发布，逐条列出 `findings` 和修改建议。
   - **区分实测与未测**：`checks` 只包含 `compliance` 与 `sourced` 两项真实检测结果；`unmeasured`（`consistency` 人设一致性、`localized` 本地化地道度）本工具未测，**绝不编造分数**。
   - 扫描结果是候选提醒，反讽/引用/科普等语境需结合上下文判断。
