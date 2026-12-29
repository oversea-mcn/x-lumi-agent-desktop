import type { ApprovalRecord } from "@lumi-desktop/db";
import { commentReplyPayloadSchema } from "@lumi-desktop/shared";
import { LumiPathClient } from "@lumi-desktop/tools-lumi";
import type { InMemorySecretStore } from "./secrets.ts";

export interface ApprovalExecutionResult {
  ok: boolean;
  result?: unknown;
  errorMessage?: string;
}

export interface ApprovalExecutor {
  execute(card: ApprovalRecord): Promise<ApprovalExecutionResult>;
}

/**
 * 社媒发布与评论回复签核执行器：
 * 遵守「不伪造成功」铁律 —— 未配置 LumiPath Token 时明确报错并引导配置，
 * 配置后按卡上冻结载荷与幂等键单次发起请求（绝不自动重试）。
 */
export class LumiPathApprovalExecutor implements ApprovalExecutor {
  private readonly baseUrl: string;
  private readonly client: LumiPathClient;

  constructor(
    private readonly secrets: InMemorySecretStore,
    baseUrl = process.env.LUMIPATH_API_BASE_URL ?? "https://app.lumipath.cn",
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.client = new LumiPathClient({
      baseUrl: this.baseUrl,
      getToken: () => this.secrets.getLumipathToken() ?? process.env.LUMIPATH_API_TOKEN,
    });
  }

  async execute(card: ApprovalRecord): Promise<ApprovalExecutionResult> {
    const token = this.secrets.getLumipathToken() ?? process.env.LUMIPATH_API_TOKEN;
    if (!token) {
      return {
        ok: false,
        errorMessage:
          "尚未连接 LumiPath 社媒发布凭证（请在左下角「设置」中填入凭证后点击「人工确认后重试」）。内容已冻结，未发生任何外发。",
      };
    }

    if (card.kind === "comment_reply") {
      const parsed = commentReplyPayloadSchema.safeParse(card.frozenPayload);
      if (!parsed.success) {
        return { ok: false, errorMessage: "评论回复签核载荷格式有误" };
      }
      try {
        const result = await this.client.replyComment({
          commentId: parsed.data.commentId,
          accountId: parsed.data.accountId,
          text: parsed.data.replyText,
          idempotencyKey: card.idempotencyKey,
        });
        return { ok: true, result };
      } catch (err) {
        return { ok: false, errorMessage: err instanceof Error ? err.message : String(err) };
      }
    }

    if (card.kind !== "social_publish") {
      return {
        ok: false,
        errorMessage: `当前桌面端暂未接入 ${card.kind} 类型的外发执行器`,
      };
    }

    try {
      const res = await fetch(`${this.baseUrl}/api/v1/social-posts`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": card.idempotencyKey,
        },
        body: JSON.stringify(card.frozenPayload),
      });
      const bodyText = await res.text();
      if (!res.ok) {
        return {
          ok: false,
          errorMessage: `发布接口返回 ${res.status}: ${bodyText.slice(0, 300)}`,
        };
      }
      let parsed: unknown = bodyText;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        // 保留原始文本
      }
      return { ok: true, result: parsed };
    } catch (err) {
      return {
        ok: false,
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
