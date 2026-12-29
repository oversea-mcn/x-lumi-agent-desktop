import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  type Api,
  type AssistantMessageEventStream,
  lazyStream,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { type ModelConfig, PROVIDER_PRESETS } from "@lumi-desktop/shared";

/** 将用户的 BYOK ModelConfig 转为 pi-ai 标准 Model 对象。 */
export function buildPiModel(config: ModelConfig): Model<Api> {
  const preset = PROVIDER_PRESETS[config.provider];
  const baseUrl = config.baseUrl ?? preset.defaultBaseUrl;
  const isOpenRouter = config.provider === "openrouter";
  return {
    id: config.modelId,
    name: `${preset.label} / ${config.modelId}`,
    api: preset.wireApi,
    provider: config.provider,
    baseUrl,
    input: ["text", "image"],
    reasoning: config.modelId.includes("deepseek-v4"),
    contextWindow:
      config.contextWindow ??
      (config.modelId.includes("deepseek-v4.1-flash") ? 1_000_000 : 128_000),
    maxTokens: config.maxTokens ?? 8_192,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    ...(isOpenRouter && preset.wireApi === "openai-completions"
      ? {
          compat: {
            openRouterRouting: {
              quantizations: ["fp8", "bf16"],
              require_parameters: true,
            },
          },
        }
      : {}),
  };
}

/** 按 model.api 懒加载对应 Wire 协议实现，避免启动时加载全部供应商 SDK。 */
export const createMultiWireStreamFn = (): StreamFn => {
  return (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    return lazyStream(
      model,
      async () => {
        switch (model.api) {
          case "anthropic-messages": {
            const mod = await import("@earendil-works/pi-ai/api/anthropic-messages");
            return mod.streamSimple(model as Model<"anthropic-messages">, context, options);
          }
          case "openai-responses": {
            const mod = await import("@earendil-works/pi-ai/api/openai-responses");
            return mod.streamSimple(model as Model<"openai-responses">, context, options);
          }
          case "google-generative-ai": {
            const mod = await import("@earendil-works/pi-ai/api/google-generative-ai");
            return mod.streamSimple(model as Model<"google-generative-ai">, context, options);
          }
          default: {
            const mod = await import("@earendil-works/pi-ai/api/openai-completions");
            return mod.streamSimple(model as Model<"openai-completions">, context, options);
          }
        }
      },
      undefined,
      options?.signal,
    );
  };
};
