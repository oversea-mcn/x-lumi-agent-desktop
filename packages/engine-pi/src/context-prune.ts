import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

function isImageContent(part: unknown): part is ImageContent {
  return (
    typeof part === "object" &&
    part !== null &&
    "type" in part &&
    (part as { type?: unknown }).type === "image"
  );
}

/**
 * 挂载在 Pi 的 transformContext 钩子中：
 * 仅保留最近 `keepRecentImageMessages` 条含图片的消息原图，更早历史里的图片在发送模型前
 * 自动替换成轻量占位文本，避免视频抽帧和网页截图撑爆 BYOK 用户的上下文与费用。
 * 原持久化记录保持完整无损。
 */
export function pruneOldMediaContext(
  messages: AgentMessage[],
  keepRecentImageMessages = 2,
): AgentMessage[] {
  const imageMsgIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg || !("content" in msg) || !Array.isArray(msg.content)) continue;
    if (msg.content.some(isImageContent)) {
      imageMsgIndices.push(i);
    }
  }

  if (imageMsgIndices.length <= keepRecentImageMessages) {
    return messages;
  }

  const keepSet = new Set(imageMsgIndices.slice(-keepRecentImageMessages));

  return messages.map((msg, idx) => {
    if (keepSet.has(idx) || !msg || !("content" in msg) || !Array.isArray(msg.content)) {
      return msg;
    }
    if (!msg.content.some(isImageContent)) {
      return msg;
    }

    const prunedContent = msg.content.map((part) => {
      if (!isImageContent(part)) return part;
      const placeholder: TextContent = {
        type: "text",
        text: `[历史图片已省略以节省上下文，MIME=${part.mimeType}；如需再次查看请重新读取本地文件]`,
      };
      return placeholder;
    });

    return {
      ...msg,
      content: prunedContent,
    } as AgentMessage;
  });
}
