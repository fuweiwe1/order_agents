import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  type ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import { hasModelApiConfig, type AppConfig } from "../config.js";

export const ORDER_AGENT_PROVIDER_ID = "order-agent-api";

export interface ProviderRuntimeLike<TModel = unknown> {
  registerProvider(providerId: string, config: ProviderConfig): void;
  getModel(providerId: string, modelId: string): TModel | undefined;
}

export function orderAgentProviderConfig(config: AppConfig): ProviderConfig {
  if (!hasModelApiConfig(config)) {
    throw new Error("model API is not configured");
  }

  const isDeepSeek = config.modelApiModel.startsWith("deepseek-");

  return {
    name: "Order Agent API",
    baseUrl: config.modelApiBaseUrl,
    apiKey: "$MODEL_API_KEY",
    api: "openai-completions",
    authHeader: true,
    models: [
      {
        id: config.modelApiModel,
        name: config.modelApiModel,
        reasoning: isDeepSeek,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 4096,
        ...(isDeepSeek
          ? {
              compat: {
                thinkingFormat: "deepseek" as const,
                requiresReasoningContentOnAssistantMessages: true,
              },
            }
          : {}),
      },
    ],
  };
}

export function registerOrderAgentProvider<TModel>(
  runtime: ProviderRuntimeLike<TModel>,
  config: AppConfig,
): TModel {
  if (!hasModelApiConfig(config)) {
    throw new Error("model API is not configured");
  }
  runtime.registerProvider(ORDER_AGENT_PROVIDER_ID, orderAgentProviderConfig(config));
  const model = runtime.getModel(ORDER_AGENT_PROVIDER_ID, config.modelApiModel);
  if (!model) {
    throw new Error("configured model is unavailable");
  }
  return model;
}

export async function createOrderAgentModelRuntime(): Promise<ModelRuntime> {
  return ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
}
