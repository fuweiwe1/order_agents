import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";
import type { Suggestion, ToolTrace } from "../domain/types.js";
import type { AgentToolContext } from "./contracts.js";
import {
  lookupOrderFixture,
  lookupTrackingFixture,
  type OrderLookupResult,
  type TrackingLookupResult,
} from "./fixtures.js";

const lookupOrderSchema = Type.Object(
  { orderId: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

const lookupTrackingSchema = Type.Object(
  { trackingNo: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

const evidenceSchema = Type.Object(
  {
    source: Type.Union([
      Type.Literal("TICKET_TEXT"),
      Type.Literal("CUSTOMER_CONTEXT"),
      Type.Literal("RULE"),
      Type.Literal("MOCK_LOOKUP"),
    ]),
    quote: Type.String({ minLength: 1 }),
    supports: Type.String({ minLength: 1 }),
    verified: Type.Boolean(),
  },
  { additionalProperties: false },
);

const previewSchema = Type.Object(
  {
    title: Type.String({ minLength: 1 }),
    steps: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    disclaimer: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const suggestionToolSchema = Type.Object(
  {
    category: Type.Union([
      Type.Literal("REFUND"),
      Type.Literal("LOGIN"),
      Type.Literal("INVOICE"),
      Type.Literal("LOGISTICS"),
      Type.Literal("OTHER"),
    ]),
    priority: Type.Union([
      Type.Literal("P0"),
      Type.Literal("P1"),
      Type.Literal("P2"),
      Type.Literal("P3"),
    ]),
    summary: Type.String({ minLength: 20, maxLength: 500 }),
    confidence: Type.Number({ minimum: 0, maximum: 1 }),
    evidence: Type.Array(evidenceSchema, { minItems: 1, maxItems: 8 }),
    recommendedAssignee: Type.Object(
      {
        team: Type.String({ minLength: 1 }),
        role: Type.String({ minLength: 1 }),
        reason: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
    missingInformation: Type.Array(Type.String({ minLength: 1 })),
    nextAction: Type.Object(
      {
        type: Type.Union([
          Type.Literal("AUTO_SUGGESTION"),
          Type.Literal("REQUEST_INFO"),
          Type.Literal("HUMAN_HANDOFF"),
        ]),
        message: Type.String({ minLength: 1 }),
        questions: Type.Array(Type.String({ minLength: 1 })),
      },
      { additionalProperties: false },
    ),
    automation: Type.Object(
      {
        eligible: Type.Boolean(),
        actionType: Type.Union([
          Type.Literal("NONE"),
          Type.Literal("SEND_RESET_GUIDE"),
          Type.Literal("PREVIEW_REFUND"),
          Type.Literal("PREVIEW_INVOICE"),
          Type.Literal("SEND_LOGISTICS_GUIDE"),
        ]),
        reason: Type.String({ minLength: 1 }),
        requiresHumanConfirmation: Type.Literal(true),
        preview: Type.Union([previewSchema, Type.Null()]),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

function resultContent(details: unknown) {
  return [{ type: "text" as const, text: JSON.stringify(details) }];
}

function successfulTrace(
  tool: ToolTrace["tool"],
  input: object,
  output: object,
  startedAt: string,
): ToolTrace {
  return {
    tool,
    status: "SUCCEEDED",
    input,
    output,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

function failedTrace(
  tool: ToolTrace["tool"],
  input: object,
  error: string,
  startedAt: string,
): ToolTrace {
  return {
    tool,
    status: "FAILED",
    input,
    output: { error },
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

export function createOrderAgentTools(context: AgentToolContext) {
  const lookupOrder = defineTool<typeof lookupOrderSchema, OrderLookupResult>({
    name: "lookup_order",
    label: "查询模拟订单",
    description: "按 orderId 查询固定的模拟订单状态。不会执行退款或其他真实操作。",
    parameters: lookupOrderSchema,
    async execute(_toolCallId, params) {
      const startedAt = new Date().toISOString();
      if (!Value.Check(lookupOrderSchema, params)) {
        const message = "invalid order lookup parameters";
        context.trace.push(failedTrace("lookup_order", { redacted: true }, message, startedAt));
        throw new Error(message);
      }

      const details = lookupOrderFixture(params.orderId);
      context.trace.push(
        successfulTrace("lookup_order", { orderId: params.orderId }, details, startedAt),
      );
      return { content: resultContent(details), details };
    },
  });

  const lookupTracking = defineTool<typeof lookupTrackingSchema, TrackingLookupResult>({
    name: "lookup_tracking",
    label: "查询模拟物流",
    description: "按 trackingNo 查询固定的模拟物流状态。不会联系承运商或修改物流。",
    parameters: lookupTrackingSchema,
    async execute(_toolCallId, params) {
      const startedAt = new Date().toISOString();
      if (!Value.Check(lookupTrackingSchema, params)) {
        const message = "invalid tracking lookup parameters";
        context.trace.push(failedTrace("lookup_tracking", { redacted: true }, message, startedAt));
        throw new Error(message);
      }

      const details = lookupTrackingFixture(params.trackingNo);
      context.trace.push(
        successfulTrace(
          "lookup_tracking",
          { trackingNo: params.trackingNo },
          details,
          startedAt,
        ),
      );
      return { content: resultContent(details), details };
    },
  });

  const submitAnalysis = defineTool<typeof suggestionToolSchema, { accepted: true }>({
    name: "submit_analysis",
    label: "提交结构化分析",
    description: "提交且仅提交一次最终工单分析。成功后结束本次 Agent 循环。",
    parameters: suggestionToolSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      const startedAt = new Date().toISOString();
      const traceInput = { redacted: true };

      if (context.submitted !== null) {
        const message = "analysis already submitted";
        context.trace.push(failedTrace("submit_analysis", traceInput, message, startedAt));
        throw new Error(message);
      }
      if (!Value.Check(suggestionToolSchema, params)) {
        const message = "invalid analysis submission";
        context.trace.push(failedTrace("submit_analysis", traceInput, message, startedAt));
        throw new Error(message);
      }

      context.submitted = structuredClone(params) as Suggestion;
      const details = { accepted: true } as const;
      context.trace.push(successfulTrace("submit_analysis", traceInput, details, startedAt));
      return { content: resultContent(details), details, terminate: true };
    },
  });

  return [lookupOrder, lookupTracking, submitAnalysis] as const;
}
