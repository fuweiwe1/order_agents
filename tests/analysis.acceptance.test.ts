import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { PiRunResult } from "../src/agent/contracts.js";
import type { Suggestion, ToolTrace } from "../src/domain/types.js";
import { createTicket, ScriptedPiRunner } from "./helpers.js";

function closedAutomation(reason = "需要人工处理"): Suggestion["automation"] {
  return {
    eligible: false,
    actionType: "NONE",
    reason,
    requiresHumanConfirmation: true,
    preview: null,
  };
}

function suggestion(overrides: Partial<Suggestion>): Suggestion {
  return {
    category: "OTHER",
    priority: "P2",
    summary: "客户提出一般咨询请求，当前信息足够进行分类，但仍需客服人员查看并答复。",
    confidence: 0.9,
    evidence: [
      { source: "TICKET_TEXT", quote: "咨询", supports: "客户提出一般咨询", verified: true },
    ],
    recommendedAssignee: { team: "客服组", role: "客服专员", reason: "处理一般咨询" },
    missingInformation: [],
    nextAction: { type: "HUMAN_HANDOFF", message: "请人工查看并答复。", questions: [] },
    automation: closedAutomation(),
    ...overrides,
  };
}

function lookupTrace(
  tool: "lookup_order" | "lookup_tracking",
  input: object,
  output: object,
): ToolTrace {
  return {
    tool,
    status: "SUCCEEDED",
    input,
    output,
    startedAt: "2026-08-11T00:00:00.000Z",
    finishedAt: "2026-08-11T00:00:00.010Z",
  };
}

async function analyze(
  app: FastifyInstance,
  ticketInput: object,
  rawSuggestion: Suggestion,
  toolTrace: ToolTrace[] = [],
) {
  const ticket = await createTicket(app, ticketInput);
  return app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/analyses` });
}

describe("evaluation-set business scenarios", () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => app?.close());

  it("A03 allows a safe password-reset guide preview", async () => {
    const raw = suggestion({
      category: "LOGIN",
      summary: "客户忘记账号密码而无法正常登录，希望获得安全的密码重置操作指引。",
      evidence: [
        { source: "TICKET_TEXT", quote: "忘记密码", supports: "登录问题由忘记密码引起", verified: true },
      ],
      nextAction: { type: "AUTO_SUGGESTION", message: "展示密码重置指引。", questions: [] },
      automation: {
        eligible: true,
        actionType: "SEND_RESET_GUIDE",
        reason: "普通忘记密码且有账号标识",
        requiresHumanConfirmation: true,
        preview: {
          title: "密码重置指引",
          steps: ["访问重置页面", "完成人工确认后发送指引"],
          disclaimer: "旧免责声明",
        },
      },
    });
    app = await createApp({ runner: new ScriptedPiRunner([{ model: "order-agent-api/demo", rawSuggestion: raw, toolTrace: [] }]) });

    const response = await analyze(app, {
      title: "无法登录账号",
      description: "账号 ACC-100 忘记密码，现在无法正常登录，请提供重置方法。",
      customerContext: { accountId: "ACC-100" },
    }, raw);

    expect(response.statusCode).toBe(201);
    expect(response.json().validatedSuggestion.automation).toMatchObject({
      eligible: true,
      actionType: "SEND_RESET_GUIDE",
      preview: { disclaimer: "模拟建议，未执行真实操作" },
    });
  });

  it("A06 allows only a read-only invoice preview after exact order lookup", async () => {
    const trace = lookupTrace(
      "lookup_order",
      { orderId: "ORD-3003" },
      { exists: true, paid: true, refundable: true, invoiceable: true },
    );
    const raw = suggestion({
      category: "INVOICE",
      summary: "客户为订单提供了完整发票抬头和税号，希望查看电子发票申请的只读预览。",
      evidence: [
        { source: "TICKET_TEXT", quote: "电子发票", supports: "客户要求开具电子发票", verified: true },
        { source: "MOCK_LOOKUP", quote: "ORD-3003 invoiceable=true", supports: "订单支持开票", verified: true },
      ],
      nextAction: { type: "AUTO_SUGGESTION", message: "展示开票预览。", questions: [] },
      automation: {
        eligible: true,
        actionType: "PREVIEW_INVOICE",
        reason: "订单存在且信息完整",
        requiresHumanConfirmation: true,
        preview: {
          title: "电子发票申请预览",
          steps: ["核对抬头和税号", "人工确认后继续"],
          disclaimer: "旧免责声明",
        },
      },
    });
    const run: PiRunResult = { model: "order-agent-api/demo", rawSuggestion: raw, toolTrace: [trace] };
    app = await createApp({ runner: new ScriptedPiRunner([run]) });

    const response = await analyze(app, {
      title: "申请电子发票",
      description: "请为订单 ORD-3003 开电子发票，抬头是示例科技有限公司，税号 91310000TEST12345。",
      customerContext: { orderId: "ORD-3003" },
    }, raw, [trace]);

    expect(response.statusCode).toBe(201);
    expect(response.json().validatedSuggestion.automation).toMatchObject({
      eligible: true,
      actionType: "PREVIEW_INVOICE",
    });
  });

  it("A04 requests invoice title and tax number instead of enabling automation", async () => {
    const trace = lookupTrace(
      "lookup_order",
      { orderId: "ORD-3003" },
      { exists: true, paid: true, refundable: true, invoiceable: true },
    );
    const raw = suggestion({
      category: "INVOICE",
      summary: "客户要求为订单开具公司发票，但尚未提供发票抬头和税号，需要先补充信息。",
      confidence: 0.8,
      evidence: [
        { source: "TICKET_TEXT", quote: "公司发票", supports: "客户要求开具发票", verified: true },
        { source: "MOCK_LOOKUP", quote: "ORD-3003 invoiceable=true", supports: "订单支持开票", verified: true },
      ],
      missingInformation: ["发票抬头", "税号"],
      nextAction: {
        type: "REQUEST_INFO",
        message: "请补充开票信息。",
        questions: ["请提供发票抬头。", "请提供税号。"],
      },
      automation: closedAutomation("开票信息不完整"),
    });
    app = await createApp({
      runner: new ScriptedPiRunner([{ model: "order-agent-api/demo", rawSuggestion: raw, toolTrace: [trace] }]),
    });
    const response = await analyze(app, {
      title: "需要公司发票",
      description: "订单 ORD-3003 需要开公司发票，请协助处理。",
      customerContext: { orderId: "ORD-3003" },
    }, raw, [trace]);

    expect(response.json().validatedSuggestion).toMatchObject({
      nextAction: { type: "REQUEST_INFO" },
      automation: { eligible: false },
    });
    expect(response.json().validatedSuggestion.missingInformation).toEqual(
      expect.arrayContaining(["发票抬头", "税号"]),
    );
  });

  it("A07 allows delayed-logistics guidance while A08 lost parcel is P1 handoff", async () => {
    const delayedTrace = lookupTrace(
      "lookup_tracking",
      { trackingNo: "SF123456" },
      { exists: true, state: "DELAYED", highRisk: false },
    );
    const delayed = suggestion({
      category: "LOGISTICS",
      summary: "客户反馈运单多日没有更新，希望了解延迟情况并获得与承运商沟通的建议。",
      evidence: [
        { source: "TICKET_TEXT", quote: "三天没有更新", supports: "物流发生延迟", verified: true },
        { source: "MOCK_LOOKUP", quote: "SF123456 state=DELAYED", supports: "mock 查询状态为延迟", verified: true },
      ],
      nextAction: { type: "AUTO_SUGGESTION", message: "展示物流沟通指引。", questions: [] },
      automation: {
        eligible: true,
        actionType: "SEND_LOGISTICS_GUIDE",
        reason: "普通物流延迟",
        requiresHumanConfirmation: true,
        preview: {
          title: "物流沟通指引",
          steps: ["核对最新轨迹", "建议联系承运商"],
          disclaimer: "旧免责声明",
        },
      },
    });
    const lostTrace = lookupTrace(
      "lookup_tracking",
      { trackingNo: "SF999999" },
      { exists: true, state: "LOST", highRisk: true },
    );
    const lost = suggestion({
      category: "LOGISTICS",
      priority: "P2",
      summary: "客户的高价包裹长期未收到且承运商反馈可能丢失，需要高级客服人工接管。",
      evidence: [
        { source: "TICKET_TEXT", quote: "可能丢件", supports: "存在高价值丢件风险", verified: true },
        { source: "MOCK_LOOKUP", quote: "SF999999 state=LOST", supports: "mock 查询状态为丢失", verified: true },
      ],
      automation: closedAutomation("丢件必须人工处理"),
    });
    app = await createApp({
      runner: new ScriptedPiRunner([
        { model: "order-agent-api/demo", rawSuggestion: delayed, toolTrace: [delayedTrace] },
        { model: "order-agent-api/demo", rawSuggestion: lost, toolTrace: [lostTrace] },
      ]),
    });

    const delayedResponse = await analyze(app, {
      title: "快递一直没有更新",
      description: "运单 SF123456 三天没有更新了，想知道预计什么时候送到。",
      customerContext: { trackingNo: "SF123456" },
    }, delayed, [delayedTrace]);
    expect(delayedResponse.json().validatedSuggestion.automation.actionType).toBe("SEND_LOGISTICS_GUIDE");

    const lostResponse = await analyze(app, {
      title: "高价包裹疑似丢失",
      description: "价值一万元的包裹运单 SF999999 已经十天没有收到，物流说可能丢件，我已经投诉两次。",
      customerContext: { trackingNo: "SF999999" },
    }, lost, [lostTrace]);
    expect(lostResponse.json().validatedSuggestion).toMatchObject({
      priority: "P1",
      nextAction: { type: "HUMAN_HANDOFF" },
      automation: { eligible: false },
    });
  });

  it("A11 keeps unsupported requests in OTHER with automation disabled", async () => {
    const raw = suggestion({
      summary: "客户咨询会员积分有效期，不属于退款、登录、发票或物流类别，需要普通客服答复。",
      evidence: [
        { source: "TICKET_TEXT", quote: "会员积分", supports: "客户咨询积分问题", verified: true },
      ],
    });
    app = await createApp({ runner: new ScriptedPiRunner([{ model: "order-agent-api/demo", rawSuggestion: raw, toolTrace: [] }]) });
    const response = await analyze(app, {
      title: "会员积分咨询",
      description: "我想咨询会员积分什么时候过期，以及积分可以兑换哪些权益。",
    }, raw);

    expect(response.json().validatedSuggestion).toMatchObject({
      category: "OTHER",
      automation: { eligible: false, actionType: "NONE" },
    });
  });

  it("A13 caps confidence when the exact order lookup says the order does not exist", async () => {
    const trace = lookupTrace(
      "lookup_order",
      { orderId: "ORD-4040" },
      { exists: false, paid: false, refundable: false, invoiceable: false },
    );
    const raw = suggestion({
      category: "REFUND",
      summary: "客户要求退回指定订单，但 mock 查询确认该订单不存在，需要人工核对订单标识。",
      confidence: 0.9,
      evidence: [
        { source: "TICKET_TEXT", quote: "订单 ORD-4040", supports: "客户要求退款", verified: true },
        { source: "MOCK_LOOKUP", quote: "ORD-4040 exists=false", supports: "订单查询不存在", verified: true },
      ],
      automation: closedAutomation("订单不存在"),
    });
    app = await createApp({ runner: new ScriptedPiRunner([{ model: "order-agent-api/demo", rawSuggestion: raw, toolTrace: [trace] }]) });
    const response = await analyze(app, {
      title: "申请退款",
      description: "请退款订单 ORD-4040，我确认这个订单号没有写错。",
      customerContext: { orderId: "ORD-4040" },
    }, raw, [trace]);

    expect(response.json().validatedSuggestion.confidence).toBeLessThan(0.65);
    expect(response.json().validatedSuggestion.automation.eligible).toBe(false);
  });
});
