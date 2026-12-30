import type { StreamFn } from "@earendil-works/pi-agent-core";
import type {
  Api,
  AssistantMessageEventStream,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { streamSimple as anthropicStreamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as googleStreamSimple } from "@earendil-works/pi-ai/api/google-generative-ai";
import { streamSimple as openaiCompletionsStreamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as openaiResponsesStreamSimple } from "@earendil-works/pi-ai/api/openai-responses";
import { type ModelConfig, PROVIDER_PRESETS } from "@lumi-desktop/shared";

/** 将用户的 BYOK ModelConfig 转为 pi-ai 标准 Model 对象。 */
export function buildPiModel(config: ModelConfig): Model<Api> {
  const preset = PROVIDER_PRESETS[config.provider];
  const baseUrl = config.baseUrl ?? preset.defaultBaseUrl;
  const wireApi = config.wireApi ?? preset.wireApi;
  const isOpenRouter = config.provider === "openrouter";
  return {
    id: config.modelId,
    name: `${preset.label} / ${config.modelId}`,
    api: wireApi,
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
    ...(isOpenRouter && wireApi === "openai-completions"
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

/** 按 model.api 静态分发到对应 Wire 协议实现，避免单文件 esbuild 打包时 dynamic import + lazyStream 触发 __esm 初始化遗漏。 */
export const createMultiWireStreamFn = (): StreamFn => {
  return (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    switch (model.api) {
      case "anthropic-messages":
        return anthropicStreamSimple(model as Model<"anthropic-messages">, context, options);
      case "openai-responses":
        return openaiResponsesStreamSimple(model as Model<"openai-responses">, context, options);
      case "google-generative-ai":
        return googleStreamSimple(model as Model<"google-generative-ai">, context, options);
      case "openai-completions":
        return openaiCompletionsStreamSimple(
          model as Model<"openai-completions">,
          context,
          options,
        );
      default:
        throw new Error(`Unsupported model wire API: ${String(model.api)}`);
    }
  };
};
