import { once } from "node:events";
import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/config.js";
import {
  ORDER_AGENT_PROVIDER_ID,
  createOrderAgentModelRuntime,
  orderAgentProviderConfig,
  registerOrderAgentProvider,
} from "../src/agent/provider.js";

const configured: AppConfig = {
  port: 3000,
  modelApiBaseUrl: "https://model.example.test/v1",
  modelApiModel: "demo-model",
  modelApiKeyConfigured: true,
  agentTimeoutMs: 30_000,
};

describe("order agent API provider", () => {
  it("registers one OpenAI-compatible model without persisting a literal key", () => {
    const model = { provider: ORDER_AGENT_PROVIDER_ID, id: "demo-model" };
    const runtime = {
      registerProvider: vi.fn(),
      getModel: vi.fn(() => model),
    };

    expect(registerOrderAgentProvider(runtime, configured)).toBe(model);
    expect(runtime.registerProvider).toHaveBeenCalledWith(ORDER_AGENT_PROVIDER_ID, {
      name: "Order Agent API",
      baseUrl: "https://model.example.test/v1",
      apiKey: "$MODEL_API_KEY",
      api: "openai-completions",
      authHeader: true,
      models: [
        {
          id: "demo-model",
          name: "demo-model",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128_000,
          maxTokens: 4096,
        },
      ],
    });
  });

  it("registers DeepSeek with its tool-calling compatibility metadata", () => {
    const deepSeekConfig = orderAgentProviderConfig({
      ...configured,
      modelApiBaseUrl: "https://api.deepseek.com",
      modelApiModel: "deepseek-v4-flash",
    });

    expect(deepSeekConfig.models?.[0]).toMatchObject({
      id: "deepseek-v4-flash",
      reasoning: true,
      compat: {
        thinkingFormat: "deepseek",
        requiresReasoningContentOnAssistantMessages: true,
      },
    });
  });

  it("rejects incomplete API configuration before provider registration", () => {
    const runtime = { registerProvider: vi.fn(), getModel: vi.fn() };

    expect(() =>
      registerOrderAgentProvider(runtime, { ...configured, modelApiKeyConfigured: false }),
    ).toThrow("model API is not configured");
    expect(runtime.registerProvider).not.toHaveBeenCalled();
  });

  it("registers and resolves the model through a real in-memory Pi ModelRuntime", async () => {
    const runtime = await createOrderAgentModelRuntime();

    const model = registerOrderAgentProvider(runtime, configured);

    expect(model).toMatchObject({
      provider: ORDER_AGENT_PROVIDER_ID,
      id: "demo-model",
      api: "openai-completions",
      baseUrl: "https://model.example.test/v1",
    });
    expect(runtime.getRegisteredProviderConfig(ORDER_AGENT_PROVIDER_ID)).toMatchObject({
      apiKey: "$MODEL_API_KEY",
      authHeader: true,
    });
  });

  it("sends thinking disabled to DeepSeek when the agent thinking level is off", async () => {
    let receiveBody!: (body: Record<string, unknown>) => void;
    const bodyReceived = new Promise<Record<string, unknown>>((resolve) => (receiveBody = resolve));
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        receiveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "test response" } }));
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("test server has no TCP port");
      const runtime = await createOrderAgentModelRuntime();
      const model = registerOrderAgentProvider(runtime, {
        ...configured,
        modelApiBaseUrl: `http://127.0.0.1:${address.port}`,
        modelApiModel: "deepseek-v4-flash",
      });

      const completion = runtime.completeSimple(
        model,
        {
          messages: [{ role: "user", content: "analyze this ticket", timestamp: Date.now() }],
        },
        { apiKey: "test-key" },
      );

      await expect(bodyReceived).resolves.toMatchObject({
        model: "deepseek-v4-flash",
        thinking: { type: "disabled" },
      });
      await completion.catch(() => undefined);
    } finally {
      server.close();
      await once(server, "close");
    }
  });
});
