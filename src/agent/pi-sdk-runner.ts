import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type CreateAgentSessionOptions,
} from "@earendil-works/pi-coding-agent";
import { hasModelApiConfig, type AppConfig } from "../config.js";
import type { Ticket } from "../domain/types.js";
import type { AgentToolContext, PiAgentRunner, PiRunResult } from "./contracts.js";
import {
  createOrderAgentModelRuntime,
  registerOrderAgentProvider,
  type ProviderRuntimeLike,
} from "./provider.js";
import { SYSTEM_PROMPT, ticketDataMessage } from "./prompt.js";
import { createOrderAgentTools } from "./tools.js";

export class AgentUnavailableError extends Error {
  constructor() {
    super("model API is not configured");
    this.name = "AgentUnavailableError";
  }
}

export class AgentInvalidOutputError extends Error {
  constructor() {
    super("agent did not submit a valid analysis");
    this.name = "AgentInvalidOutputError";
  }
}

export class AgentSessionError extends Error {
  constructor() {
    super("Pi session failed");
    this.name = "AgentSessionError";
  }
}

interface OrderAgentSession {
  prompt(message: string): Promise<void>;
  abort(): Promise<void>;
  dispose(): void;
  errorMessage?(): string | undefined;
}

export interface OrderAgentSessionOptions {
  noTools: "builtin";
  customTools: ReturnType<typeof createOrderAgentTools>;
  sessionManager: ReturnType<typeof SessionManager.inMemory>;
  settingsManager: SettingsManager;
  resourceLoader: DefaultResourceLoader;
  modelRuntime: unknown;
  model: unknown;
  thinkingLevel: "off";
}

export type OrderAgentSessionFactory = (
  options: OrderAgentSessionOptions,
) => Promise<{ session: OrderAgentSession }>;

export interface PiSdkRunnerDependencies {
  sessionFactory?: OrderAgentSessionFactory;
  runtimeFactory?: () => Promise<ProviderRuntimeLike>;
  cwd?: string;
}

const defaultSessionFactory: OrderAgentSessionFactory = async (options) => {
  const result = await createAgentSession(options as unknown as CreateAgentSessionOptions);
  return {
    session: {
      prompt: (message) => result.session.prompt(message),
      abort: () => result.session.abort(),
      dispose: () => result.session.dispose(),
      errorMessage: () => result.session.agent.state.errorMessage,
    },
  };
};

export class PiSdkRunner implements PiAgentRunner {
  readonly name = "pi-agent-v1" as const;
  private readonly sessionFactory: OrderAgentSessionFactory;
  private readonly runtimeFactory: () => Promise<ProviderRuntimeLike>;
  private readonly cwd: string;

  constructor(
    private readonly config: AppConfig,
    dependencies: PiSdkRunnerDependencies = {},
  ) {
    this.sessionFactory = dependencies.sessionFactory ?? defaultSessionFactory;
    this.runtimeFactory = dependencies.runtimeFactory ?? createOrderAgentModelRuntime;
    this.cwd = dependencies.cwd ?? process.cwd();
  }

  async isConfigured(): Promise<boolean> {
    return hasModelApiConfig(this.config);
  }

  async run(ticket: Ticket, signal: AbortSignal): Promise<PiRunResult> {
    if (!(await this.isConfigured())) {
      throw new AgentUnavailableError();
    }
    signal.throwIfAborted();

    const runtime = await this.runtimeFactory();
    signal.throwIfAborted();
    const model = registerOrderAgentProvider(runtime, this.config);
    const context: AgentToolContext = { trace: [], submitted: null };
    const customTools = createOrderAgentTools(context);
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
      retry: { enabled: false },
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: this.cwd,
      agentDir: this.cwd,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: SYSTEM_PROMPT,
    });
    await resourceLoader.reload();
    signal.throwIfAborted();

    const { session } = await this.sessionFactory({
      noTools: "builtin",
      customTools,
      sessionManager: SessionManager.inMemory(this.cwd),
      settingsManager,
      resourceLoader,
      modelRuntime: runtime,
      model,
      thinkingLevel: "off",
    });
    const abortSession = () => {
      void session.abort().catch(() => undefined);
    };
    signal.addEventListener("abort", abortSession, { once: true });

    try {
      if (signal.aborted) {
        await session.abort();
        signal.throwIfAborted();
      }
      await session.prompt(ticketDataMessage(ticket));
      signal.throwIfAborted();
      if (session.errorMessage?.()) {
        throw new AgentSessionError();
      }
      const submissions = context.trace.filter((entry) => entry.tool === "submit_analysis");
      const finalTrace = context.trace.at(-1);
      if (
        !context.submitted ||
        submissions.length !== 1 ||
        submissions[0]?.status !== "SUCCEEDED" ||
        finalTrace?.tool !== "submit_analysis"
      ) {
        throw new AgentInvalidOutputError();
      }
      return {
        model: `order-agent-api/${this.config.modelApiModel}`,
        rawSuggestion: structuredClone(context.submitted),
        toolTrace: structuredClone(context.trace),
      };
    } finally {
      signal.removeEventListener("abort", abortSession);
      session.dispose();
    }
  }
}
