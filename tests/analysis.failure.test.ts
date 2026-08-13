import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { PiRunResult } from "../src/agent/contracts.js";
import { createTicket, ScriptedPiRunner } from "./helpers.js";

const invalidResult = {
  model: "order-agent-api/demo-model",
  rawSuggestion: { category: "REFUND" },
  toolTrace: [],
} as unknown as PiRunResult;

const safeResult: PiRunResult = {
  model: "order-agent-api/demo-model",
  rawSuggestion: {
    category: "REFUND",
    priority: "P2",
    summary: "客户反馈订单重复购买，希望核实退款资格后由人工继续处理退款申请。",
    confidence: 0.9,
    evidence: [
      { source: "TICKET_TEXT", quote: "重复购买", supports: "客户要求退款", verified: true },
      { source: "MOCK_LOOKUP", quote: "ORD-1001 refundable=true", supports: "订单可以退款", verified: true },
    ],
    recommendedAssignee: { team: "售后组", role: "退款专员", reason: "处理退款申请" },
    missingInformation: [],
    nextAction: { type: "HUMAN_HANDOFF", message: "请人工核对退款建议。", questions: [] },
    automation: {
      eligible: false,
      actionType: "NONE",
      reason: "保留人工处理",
      requiresHumanConfirmation: true,
      preview: null,
    },
  },
  toolTrace: [
    {
      tool: "lookup_order",
      status: "SUCCEEDED",
      input: { orderId: "ORD-1001" },
      output: { exists: true, paid: true, refundable: true, invoiceable: true },
      startedAt: "2026-08-11T00:00:00.000Z",
      finishedAt: "2026-08-11T00:00:00.010Z",
    },
  ],
};

describe("analysis failure recovery", () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => app?.close());

  it("returns 503 and persists a safe FAILED run when API config is absent", async () => {
    app = await createApp({ runner: new ScriptedPiRunner([], false) });
    const ticket = await createTicket(app);

    const response = await app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/analyses` });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: { code: "AGENT_UNAVAILABLE", message: "Agent 模型 API 尚未配置" },
    });
    const history = await app.inject({ method: "GET", url: `/api/tickets/${ticket.id}/analyses` });
    expect(history.json()[0]).toMatchObject({
      state: "FAILED",
      model: null,
      rawSuggestion: null,
      error: { code: "AGENT_UNAVAILABLE" },
    });
  });

  it("maps structurally invalid output to a safe 502", async () => {
    app = await createApp({ runner: new ScriptedPiRunner([invalidResult]) });
    const ticket = await createTicket(app);

    const response = await app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/analyses` });

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe("AGENT_INVALID_OUTPUT");
  });

  it("does not leak provider errors", async () => {
    app = await createApp({
      runner: new ScriptedPiRunner([new Error("provider rejected sk-secret-value")]),
    });
    const ticket = await createTicket(app);

    const response = await app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/analyses` });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({
      error: { code: "AGENT_FAILED", message: "Agent 分析失败，请稍后重试" },
    });
    expect(response.body).not.toContain("sk-secret-value");
  });

  it("aborts a slow runner and returns 504", async () => {
    const waitForAbort = (_ticket: unknown, signal: AbortSignal) =>
      new Promise<PiRunResult>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("timed out with secret", "AbortError")),
          { once: true },
        );
      });
    app = await createApp({
      runner: new ScriptedPiRunner([waitForAbort as never]),
      agentTimeoutMs: 20,
    });
    const ticket = await createTicket(app);

    const response = await app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/analyses` });

    expect(response.statusCode).toBe(504);
    expect(response.json().error.code).toBe("AGENT_TIMEOUT");
    expect(response.body).not.toContain("secret");
  });

  it("returns 504 even when a runner ignores the abort signal", async () => {
    const neverReturns = () => new Promise<PiRunResult>(() => undefined);
    app = await createApp({
      runner: new ScriptedPiRunner([neverReturns as never]),
      agentTimeoutMs: 20,
    });
    const ticket = await createTicket(app);

    const outcome = await Promise.race([
      app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/analyses` }),
      new Promise<"test-timeout">((resolve) => setTimeout(() => resolve("test-timeout"), 200)),
    ]);

    expect(outcome).not.toBe("test-timeout");
    if (outcome === "test-timeout") return;
    expect(outcome.statusCode).toBe(504);
    expect(outcome.json().error.code).toBe("AGENT_TIMEOUT");
  });

  it("keeps the previous successful result when a later analysis fails", async () => {
    app = await createApp({
      runner: new ScriptedPiRunner([safeResult, new Error("later provider failure")]),
    });
    const ticket = await createTicket(app);
    const first = await app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/analyses` });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/analyses` });
    expect(second.statusCode).toBe(502);

    const detail = await app.inject({ method: "GET", url: `/api/tickets/${ticket.id}` });
    expect(detail.json().ticket).toMatchObject({ version: 2, latestAnalysisId: first.json().id });
    expect(detail.json().latestAnalysis.id).toBe(first.json().id);
    const history = await app.inject({ method: "GET", url: `/api/tickets/${ticket.id}/analyses` });
    expect(history.json()).toHaveLength(2);
    expect(history.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ state: "FAILED", error: { code: "AGENT_FAILED", message: "Agent 分析失败，请稍后重试" } })]),
    );
  });
});
