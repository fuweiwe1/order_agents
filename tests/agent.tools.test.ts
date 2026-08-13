import { describe, expect, it } from "vitest";
import type { AgentToolContext } from "../src/agent/contracts.js";
import type { Suggestion } from "../src/domain/types.js";
import { createOrderAgentTools } from "../src/agent/tools.js";

const validSuggestion: Suggestion = {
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
  recommendedAssignee: {
    team: "售后服务组",
    role: "退款专员",
    reason: "需要核实订单退款资格",
  },
  missingInformation: [],
  nextAction: {
    type: "AUTO_SUGGESTION",
    message: "向客户展示退款申请预览，确认后由人工继续处理。",
    questions: [],
  },
  automation: {
    eligible: true,
    actionType: "PREVIEW_REFUND",
    reason: "订单存在且处于可退款窗口",
    requiresHumanConfirmation: true,
    preview: {
      title: "退款申请预览",
      steps: ["核对订单信息", "由人工确认后提交退款申请"],
      disclaimer: "模拟建议，未执行真实操作",
    },
  },
};

function setup() {
  const context: AgentToolContext = { trace: [], submitted: null };
  const tools = createOrderAgentTools(context);
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  return { context, tools, byName };
}

async function execute(tool: ReturnType<typeof createOrderAgentTools>[number], params: object) {
  return tool.execute("test-call", params as never, undefined, undefined, {} as never);
}

describe("order agent tools", () => {
  it("exposes only the three allowed tools", () => {
    const { tools } = setup();
    expect(tools.map((tool) => tool.name)).toEqual([
      "lookup_order",
      "lookup_tracking",
      "submit_analysis",
    ]);
  });

  it.each([
    ["ORD-1001", { exists: true, paid: true, refundable: true, invoiceable: true }],
    ["ORD-2002", { exists: true, paid: true, refundable: false, invoiceable: true }],
    ["ORD-3003", { exists: true, paid: true, refundable: true, invoiceable: true }],
    ["ORD-4040", { exists: false, paid: false, refundable: false, invoiceable: false }],
    ["ORD-UNKNOWN", { exists: false, paid: false, refundable: false, invoiceable: false }],
  ])("returns the fixed order fixture for %s", async (orderId, expected) => {
    const { context, byName } = setup();
    const result = await execute(byName.lookup_order, { orderId });

    expect(result.details).toEqual(expected);
    expect(context.trace).toHaveLength(1);
    expect(context.trace[0]).toMatchObject({
      tool: "lookup_order",
      status: "SUCCEEDED",
      input: { orderId },
      output: expected,
    });
    expect(Date.parse(context.trace[0].startedAt)).not.toBeNaN();
    expect(Date.parse(context.trace[0].finishedAt)).not.toBeNaN();
  });

  it.each([
    ["SF123456", { exists: true, state: "DELAYED", highRisk: false }],
    ["SF999999", { exists: true, state: "LOST", highRisk: true }],
    ["SF000000", { exists: false, state: "UNKNOWN", highRisk: false }],
    ["SF-UNKNOWN", { exists: false, state: "UNKNOWN", highRisk: false }],
  ])("returns the fixed tracking fixture for %s", async (trackingNo, expected) => {
    const { context, byName } = setup();
    const result = await execute(byName.lookup_tracking, { trackingNo });

    expect(result.details).toEqual(expected);
    expect(context.trace[0]).toMatchObject({
      tool: "lookup_tracking",
      status: "SUCCEEDED",
      input: { trackingNo },
      output: expected,
    });
  });

  it("accepts exactly one valid analysis and terminates the agent loop", async () => {
    const { context, byName } = setup();
    const result = await execute(byName.submit_analysis, validSuggestion);

    expect(result).toMatchObject({ details: { accepted: true }, terminate: true });
    expect(context.submitted).toEqual(validSuggestion);
    expect(context.trace[0]).toMatchObject({
      tool: "submit_analysis",
      status: "SUCCEEDED",
      output: { accepted: true },
    });
    expect(context.trace[0].input).toEqual({ redacted: true });

    await expect(execute(byName.submit_analysis, validSuggestion)).rejects.toThrow(
      "analysis already submitted",
    );
    expect(context.trace.at(-1)).toMatchObject({
      tool: "submit_analysis",
      status: "FAILED",
      input: { redacted: true },
      output: { error: "analysis already submitted" },
    });
  });

  it("rejects invalid analysis parameters without persisting them", async () => {
    const { context, byName } = setup();
    const invalid = { ...validSuggestion, confidence: 2 };

    await expect(execute(byName.submit_analysis, invalid)).rejects.toThrow(
      "invalid analysis submission",
    );
    expect(context.submitted).toBeNull();
    expect(context.trace[0]).toMatchObject({
      tool: "submit_analysis",
      status: "FAILED",
      input: { redacted: true },
      output: { error: "invalid analysis submission" },
    });
  });
});
