import { type Api, type Model, normalizeContext } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { ByokProviderId } from "@lumi-desktop/shared";
import { describe, expect, it } from "vitest";
import { buildPiModel, createMultiWireStreamFn } from "./model-router.ts";

describe("model-router", () => {
  it("maps provider presets to expected wire APIs and OpenRouter routing", () => {
    const openrouter = buildPiModel({
      provider: "openrouter",
      modelId: "deepseek/deepseek-v4.1-flash-1214",
    });
    expect(openrouter.api).toBe("openai-completions");
    expect(openrouter.reasoning).toBe(true);
    expect(openrouter.contextWindow).toBe(1_000_000);
    expect(openrouter.compat).toEqual({
      openRouterRouting: {
        quantizations: ["fp8", "bf16"],
        require_parameters: true,
      },
    });

    const anthropic = buildPiModel({ provider: "anthropic", modelId: "claude-sonnet-4-5" });
    expect(anthropic.api).toBe("anthropic-messages");

    const openai = buildPiModel({ provider: "openai", modelId: "gpt-4.1" });
    expect(openai.api).toBe("openai-responses");

    const google = buildPiModel({ provider: "google", modelId: "gemini-2.5-flash" });
    expect(google.api).toBe("google-generative-ai");

    const cloudProxied = buildPiModel({
      provider: "openrouter",
      modelId: "deepseek/deepseek-v4.1-flash-1214",
      wireApi: "anthropic-messages",
      baseUrl: "http://127.0.0.1:18710/llm/cloud/ws_1",
    });
    expect(cloudProxied.api).toBe("anthropic-messages");
    expect(cloudProxied.baseUrl).toBe("http://127.0.0.1:18710/llm/cloud/ws_1");
    expect(cloudProxied.compat).toBeUndefined();
  });

  it.each<[ByokProviderId, string, string]>([
    ["openrouter", "deepseek/deepseek-v4.1-flash-1214", "openai-completions"],
    ["anthropic", "claude-sonnet-4-5", "anthropic-messages"],
    ["openai", "gpt-4.1", "openai-responses"],
    ["google", "gemini-2.5-flash", "google-generative-ai"],
  ])(
    "dispatches %s (%s) over %s and returns AssistantMessageEventStream synchronously",
    async (provider, modelId, expectedApi) => {
      const streamFn = createMultiWireStreamFn();
      const model = buildPiModel({
        provider,
        modelId,
        baseUrl: "http://127.0.0.1:1",
      });
      const controller = new AbortController();
      controller.abort();

      const context = normalizeContext({
        messages: [{ role: "user", content: "ping", timestamp: Date.now() }],
      });
      const stream = streamFn(model, context, {
        apiKey: "test-key",
        signal: controller.signal,
      });

      expect(stream).toBeInstanceOf(AssistantMessageEventStream);
      if (!(stream instanceof AssistantMessageEventStream)) {
        throw new Error("Expected synchronous AssistantMessageEventStream");
      }
      const result = await stream.result();
      expect(result.api).toBe(expectedApi);
      expect(result.stopReason).toBe("aborted");
    },
  );

  it("throws explicitly for unsupported model.api instead of falling back", () => {
    const streamFn = createMultiWireStreamFn();
    const invalidModel = {
      ...buildPiModel({ provider: "openrouter", modelId: "deepseek/deepseek-v4.1-flash-1214" }),
      api: "unsupported-wire-api" as Api,
    } as Model<Api>;
    const context = normalizeContext({
      messages: [{ role: "user", content: "ping", timestamp: Date.now() }],
    });

    expect(() => streamFn(invalidModel, context, { apiKey: "test-key" })).toThrowError(
      "Unsupported model wire API: unsupported-wire-api",
    );
  });
});
