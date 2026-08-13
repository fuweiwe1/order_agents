import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { PiRunResult } from "../src/agent/contracts.js";
import type { Suggestion } from "../src/domain/types.js";
import { createTicket, ScriptedPiRunner } from "./helpers.js";

const suggestion: Suggestion = {
  category: "REFUND",
  priority: "P2",
  summary: "客户反馈订单重复购买，希望在核实退款资格后取消订单并申请退款。",
  confidence: 0.92,
  evidence: [
    { source: "TICKET_TEXT", quote: "重复购买", supports: "主要诉求是退款", verified: true },
    { source: "MOCK_LOOKUP", quote: "refundable=true", supports: "具备退款资格", verified: true },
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

const piResult: PiRunResult = {
  model: "order-agent-api/demo-model",
  rawSuggestion: suggestion,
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

async function createAnalyzedTicket(app: FastifyInstance) {
  const ticket = await createTicket(app);
  const response = await app.inject({
    method: "POST",
    url: `/api/tickets/${ticket.id}/analyses`,
  });
  expect(response.statusCode).toBe(201);
  return { ticket: response.json().ticket ?? ticket, analysis: response.json() };
}

describe("human review and ticket state", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await createApp({
      runner: new ScriptedPiRunner([piResult, piResult, piResult, piResult]),
    });
  });
  afterEach(async () => app.close());

  it("confirms the validated decision without mutating the analysis", async () => {
    const { ticket, analysis } = await createAnalyzedTicket(app);

    const response = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/analyses/${analysis.id}/reviews`,
      payload: { action: "CONFIRM", expectedTicketVersion: 2, comment: "证据完整，同意建议" },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      ticketId: ticket.id,
      analysisId: analysis.id,
      action: "CONFIRM",
      finalDecision: analysis.validatedSuggestion,
      changes: {},
    });
    const detail = await app.inject({ method: "GET", url: `/api/tickets/${ticket.id}` });
    expect(detail.json().ticket).toMatchObject({ version: 3, status: "ANALYZED" });
    expect(detail.json().latestReview.id).toBe(response.json().id);
    expect(detail.json().latestAnalysis).toEqual(analysis);
  });

  it("records allowed field-level modifications and re-runs safety gates", async () => {
    const { ticket, analysis } = await createAnalyzedTicket(app);
    const summary = "人工复核后确认客户重复购买，但该工单应升级处理并由高级客服继续核查退款。";

    const response = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/analyses/${analysis.id}/reviews`,
      payload: {
        action: "MODIFY",
        expectedTicketVersion: 2,
        comment: "客户已经多次投诉，需要升级优先级",
        overrides: { priority: "P1", summary },
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().finalDecision).toMatchObject({
      priority: "P1",
      summary,
      automation: { eligible: false, actionType: "NONE", preview: null },
    });
    expect(response.json().changes).toEqual({
      priority: { before: "P2", after: "P1" },
      summary: { before: analysis.validatedSuggestion.summary, after: summary },
    });
    const history = await app.inject({
      method: "GET",
      url: `/api/tickets/${ticket.id}/analyses`,
    });
    expect(history.json()[0]).toEqual(analysis);
  });

  it("rejects automation overrides and stale ticket versions", async () => {
    const { ticket, analysis } = await createAnalyzedTicket(app);

    const forbidden = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/analyses/${analysis.id}/reviews`,
      payload: {
        action: "MODIFY",
        expectedTicketVersion: 2,
        comment: "试图越权开启自动化",
        overrides: { automation: { eligible: true } },
      },
    });
    expect(forbidden.statusCode).toBe(400);
    expect(forbidden.json().error.code).toBe("VALIDATION_ERROR");

    const stale = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/analyses/${analysis.id}/reviews`,
      payload: { action: "CONFIRM", expectedTicketVersion: 1 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");
  });

  it("rejects reviewing an analysis through another ticket", async () => {
    const { analysis } = await createAnalyzedTicket(app);
    const other = await createTicket(app, {
      title: "另一个退款工单",
      description: "这是另一个订单 ORD-1001 的退款请求，请协助处理。",
      customerContext: { orderId: "ORD-1001" },
    });

    const response = await app.inject({
      method: "POST",
      url: `/api/tickets/${other.id}/analyses/${analysis.id}/reviews`,
      payload: { action: "CONFIRM", expectedTicketVersion: 1 },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe("NOT_FOUND");
  });

  it("enforces the transition table, optimistic locking, and CLOSED finality", async () => {
    const ticket = await createTicket(app);

    const invalid = await app.inject({
      method: "PATCH",
      url: `/api/tickets/${ticket.id}/status`,
      payload: { status: "RESOLVED", expectedTicketVersion: 1 },
    });
    expect(invalid.statusCode).toBe(409);
    expect(invalid.json().error.code).toBe("INVALID_TRANSITION");

    let version = 1;
    for (const status of ["IN_PROGRESS", "RESOLVED", "CLOSED"] as const) {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/tickets/${ticket.id}/status`,
        payload: { status, expectedTicketVersion: version },
      });
      expect(response.statusCode).toBe(200);
      version += 1;
      expect(response.json()).toMatchObject({ status, version });
    }

    const afterClosed = await app.inject({
      method: "PATCH",
      url: `/api/tickets/${ticket.id}/status`,
      payload: { status: "IN_PROGRESS", expectedTicketVersion: version },
    });
    expect(afterClosed.statusCode).toBe(409);
    expect(afterClosed.json().error.code).toBe("TICKET_CLOSED");

    const analyzeClosed = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/analyses`,
    });
    expect(analyzeClosed.statusCode).toBe(409);
    expect(analyzeClosed.json().error.code).toBe("TICKET_CLOSED");
  });

  it("does not let a late analysis overwrite a concurrent CLOSED update", async () => {
    await app.close();
    let releaseAnalysis!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const blockedResult = async () => {
      markStarted();
      await new Promise<void>((resolve) => (releaseAnalysis = resolve));
      return piResult;
    };
    app = await createApp({ runner: new ScriptedPiRunner([blockedResult as never]) });
    const ticket = await createTicket(app);

    const analysisRequest = app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/analyses`,
    });
    await started;
    const closed = await app.inject({
      method: "PATCH",
      url: `/api/tickets/${ticket.id}/status`,
      payload: { status: "CLOSED", expectedTicketVersion: 1 },
    });
    expect(closed.statusCode).toBe(200);
    releaseAnalysis();

    const analysis = await analysisRequest;
    expect(analysis.statusCode).toBe(409);
    expect(analysis.json().error.code).toBe("VERSION_CONFLICT");
    const detail = await app.inject({ method: "GET", url: `/api/tickets/${ticket.id}` });
    expect(detail.json().ticket).toMatchObject({ status: "CLOSED", version: 2, latestAnalysisId: null });
  });
});
