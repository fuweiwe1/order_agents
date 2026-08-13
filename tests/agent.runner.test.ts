import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/config.js";
import type { Suggestion, Ticket } from "../src/domain/types.js";
import {
  AgentUnavailableError,
  PiSdkRunner,
  type OrderAgentSessionFactory,
} from "../src/agent/pi-sdk-runner.js";
import { SYSTEM_PROMPT, ticketDataMessage } from "../src/agent/prompt.js";

const config: AppConfig = {
  port: 3000,
  modelApiBaseUrl: "https://model.example.test/v1",
  modelApiModel: "demo-model",
  modelApiKeyConfigured: true,
  agentTimeoutMs: 30_000,
};

const ticket: Ticket = {
  id: "T-1",
  title: "申请订单退款",
  description: "订单 ORD-1001 重复购买，希望取消并退款。",
  customerContext: { orderId: "ORD-1001" },
  status: "NEW",
  version: 1,
  latestAnalysisId: null,
  createdAt: "2026-08-11T00:00:00.000Z",
  updatedAt: "2026-08-11T00:00:00.000Z",
};

const suggestion: Suggestion = {
  category: "REFUND",
  priority: "P2",
  summary: "客户反馈订单重复购买，希望在核实退款资格后取消订单并申请退款。",
  confidence: 0.92,
  evidence: [
    {
      source: "TICKET_TEXT",
      quote: "重复购买",
      supports: "客户的主要诉求是退款",
      verified: true,
    },
  ],
  recommendedAssignee: { team: "售后组", role: "退款专员", reason: "处理退款申请" },
  missingInformation: [],
  nextAction: { type: "AUTO_SUGGESTION", message: "展示退款预览", questions: [] },
  automation: {
    eligible: true,
    actionType: "PREVIEW_REFUND",
    reason: "订单具备退款资格",
    requiresHumanConfirmation: true,
    preview: {
      title: "退款预览",
      steps: ["核对订单", "人工确认"],
      disclaimer: "模拟建议，未执行真实操作",
    },
  },
};

function fakeRuntime() {
  return {
    registerProvider: vi.fn(),
    getModel: vi.fn(() => ({ provider: "order-agent-api", id: "demo-model" })),
  };
}

describe("direct Pi SDK runner", () => {
  it("creates a constrained in-memory session and returns submit_analysis", async () => {
    let capturedOptions: Parameters<OrderAgentSessionFactory>[0] | undefined;
    let capturedPrompt = "";
    const dispose = vi.fn();
    const sessionFactory: OrderAgentSessionFactory = async (options) => {
      capturedOptions = options;
      return {
        session: {
          async prompt(message) {
            capturedPrompt = message;
            const submit = options.customTools.find((tool) => tool.name === "submit_analysis");
            await submit?.execute("submit", suggestion as never, undefined, undefined, {} as never);
          },
          abort: vi.fn(async () => undefined),
          dispose,
        },
      };
    };
    const runner = new PiSdkRunner(config, {
      sessionFactory,
      runtimeFactory: async () => fakeRuntime(),
    });

    const result = await runner.run(ticket, new AbortController().signal);

    expect(await runner.isConfigured()).toBe(true);
    expect(capturedOptions?.noTools).toBe("builtin");
    expect(capturedOptions?.customTools.map((tool) => tool.name)).toEqual([
      "lookup_order",
      "lookup_tracking",
      "submit_analysis",
    ]);
    expect(capturedOptions?.sessionManager).toBeDefined();
    expect(capturedPrompt).toBe(ticketDataMessage(ticket));
    expect(capturedPrompt).toContain(ticket.description);
    expect(SYSTEM_PROMPT).not.toContain(ticket.description);
    expect(result).toEqual({
      model: "order-agent-api/demo-model",
      rawSuggestion: suggestion,
      toolTrace: [expect.objectContaining({ tool: "submit_analysis", status: "SUCCEEDED" })],
    });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it.each([
    { modelApiBaseUrl: null },
    { modelApiModel: null },
    { modelApiKeyConfigured: false },
  ])("is unavailable when one API setting is absent: %#", async (override) => {
    const sessionFactory = vi.fn();
    const runner = new PiSdkRunner({ ...config, ...override }, { sessionFactory });

    expect(await runner.isConfigured()).toBe(false);
    await expect(runner.run(ticket, new AbortController().signal)).rejects.toBeInstanceOf(
      AgentUnavailableError,
    );
    expect(sessionFactory).not.toHaveBeenCalled();
  });

  it("aborts and disposes the Pi session when the caller cancels", async () => {
    const abort = vi.fn(async () => undefined);
    const dispose = vi.fn();
    let releasePrompt: (() => void) | undefined;
    const sessionFactory: OrderAgentSessionFactory = async () => ({
      session: {
        prompt: () => new Promise<void>((resolve) => (releasePrompt = resolve)),
        abort,
        dispose,
      },
    });
    const runner = new PiSdkRunner(config, {
      sessionFactory,
      runtimeFactory: async () => fakeRuntime(),
    });
    const controller = new AbortController();
    const run = runner.run(ticket, controller.signal);
    await vi.waitFor(() => expect(releasePrompt).toBeTypeOf("function"));

    controller.abort();
    releasePrompt?.();

    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(abort).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("rejects the whole run after a duplicate submit attempt", async () => {
    const sessionFactory: OrderAgentSessionFactory = async (options) => ({
      session: {
        async prompt() {
          const submit = options.customTools.find((tool) => tool.name === "submit_analysis");
          await submit?.execute("first", suggestion as never, undefined, undefined, {} as never);
          try {
            await submit?.execute("second", suggestion as never, undefined, undefined, {} as never);
          } catch {
            // Pi records the failed tool attempt; the runner must reject the full run.
          }
        },
        abort: vi.fn(async () => undefined),
        dispose: vi.fn(),
      },
    });
    const runner = new PiSdkRunner(config, {
      sessionFactory,
      runtimeFactory: async () => fakeRuntime(),
    });

    await expect(runner.run(ticket, new AbortController().signal)).rejects.toMatchObject({
      name: "AgentInvalidOutputError",
    });
  });

  it("surfaces a Pi session/provider error distinctly from missing submit", async () => {
    const sessionFactory: OrderAgentSessionFactory = async () => ({
      session: {
        prompt: vi.fn(async () => undefined),
        abort: vi.fn(async () => undefined),
        dispose: vi.fn(),
        errorMessage: () => "provider rejected a secret credential",
      },
    });
    const runner = new PiSdkRunner(config, {
      sessionFactory,
      runtimeFactory: async () => fakeRuntime(),
    });

    await expect(runner.run(ticket, new AbortController().signal)).rejects.toMatchObject({
      name: "AgentSessionError",
      message: "Pi session failed",
    });
  });

  it("aborts without prompting when cancellation happens during session creation", async () => {
    let releaseFactory!: () => void;
    let markFactoryStarted!: () => void;
    const factoryStarted = new Promise<void>((resolve) => (markFactoryStarted = resolve));
    const prompt = vi.fn(async () => undefined);
    const abort = vi.fn(async () => undefined);
    const dispose = vi.fn();
    const sessionFactory: OrderAgentSessionFactory = async () => {
      markFactoryStarted();
      await new Promise<void>((resolve) => (releaseFactory = resolve));
      return { session: { prompt, abort, dispose } };
    };
    const runner = new PiSdkRunner(config, {
      sessionFactory,
      runtimeFactory: async () => fakeRuntime(),
    });
    const controller = new AbortController();
    const run = runner.run(ticket, controller.signal);
    await factoryStarted;

    controller.abort();
    releaseFactory();

    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(prompt).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
