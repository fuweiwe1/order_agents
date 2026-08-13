export interface AppConfig {
  port: number;
  modelApiBaseUrl: string | null;
  modelApiModel: string | null;
  modelApiKeyConfigured: boolean;
  agentTimeoutMs: number;
}

export type ConfiguredAppConfig = AppConfig & {
  modelApiBaseUrl: string;
  modelApiModel: string;
  modelApiKeyConfigured: true;
};

function parsePositiveInteger(value: string | undefined, fallback: number, name: string): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function validateBaseUrl(value: string | undefined): string | null {
  const normalized = value?.trim();
  if (!normalized) return null;
  const url = new URL(normalized);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("MODEL_API_BASE_URL must use HTTPS except for localhost");
  }
  return normalized.replace(/\/$/, "");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: parsePositiveInteger(env.PORT, 3000, "PORT"),
    modelApiBaseUrl: validateBaseUrl(env.MODEL_API_BASE_URL),
    modelApiModel: env.MODEL_API_MODEL?.trim() || null,
    modelApiKeyConfigured: Boolean(env.MODEL_API_KEY?.trim()),
    agentTimeoutMs: parsePositiveInteger(env.AGENT_TIMEOUT_MS, 30_000, "AGENT_TIMEOUT_MS"),
  };
}

export function hasModelApiConfig(config: AppConfig): config is ConfiguredAppConfig {
  return Boolean(config.modelApiBaseUrl && config.modelApiModel && config.modelApiKeyConfigured);
}
