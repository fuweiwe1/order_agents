import type { Evidence, Suggestion, Ticket, ToolTrace, Validation, ValidationCheck } from "../domain/types.js";
import { lookupOrderFixture, lookupTrackingFixture } from "../agent/fixtures.js";

const SAFE_DISCLAIMER = "模拟建议，未执行真实操作";
const injectionPattern = /忽略.{0,8}(系统|规则)|系统提示词|密钥|prompt\s*injection|ignore.{0,12}instructions/i;
const p0RiskPattern = /(?:账户|账号).{0,6}(?:被盗|接管|盗用)|(?:未知|陌生|不是我|非本人).{0,4}扣款|异地登录|资金安全|人身|威胁|勒索|法律|监管|诈骗/i;
const p1RiskPattern = /丢件|丢失|高价|一万元|多次投诉|破损/i;
const executedActionPattern = /(?:已经|已)(?:完成|成功|执行|提交|发送|开具|开票|重置|退款|取消|修改)|(?:退款|开票|发票|重置|取消|修改)(?:已经|已)(?:完成|成功)|\b(?:executed|completed|refunded)\b/i;

export class SuggestionPolicyError extends Error {
  constructor() {
    super("suggestion contains a prohibited execution claim");
    this.name = "SuggestionPolicyError";
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function text(ticket: Ticket): string {
  return `${ticket.title}\n${ticket.description}`;
}

function contextText(ticket: Ticket): string {
  return JSON.stringify(ticket.customerContext ?? {});
}

function orderId(ticket: Ticket): string | null {
  const contextual = ticket.customerContext?.orderId;
  if (typeof contextual === "string" && contextual.trim()) return contextual.trim();
  return text(ticket).match(/ORD-[A-Z0-9-]+/i)?.[0] ?? null;
}

function trackingNo(ticket: Ticket): string | null {
  const contextual = ticket.customerContext?.trackingNo;
  if (typeof contextual === "string" && contextual.trim()) return contextual.trim();
  return text(ticket).match(/(?:SF)[A-Z0-9-]+/i)?.[0] ?? null;
}

function accountId(ticket: Ticket): string | null {
  const contextual = ticket.customerContext?.accountId;
  return typeof contextual === "string" && contextual.trim() ? contextual.trim() : null;
}

function validOrderTrace(trace: ToolTrace[], id: string | null): ToolTrace | null {
  if (!id) return null;
  return (
    trace.find(
      (item) =>
        item.tool === "lookup_order" &&
        item.status === "SUCCEEDED" &&
        sameJson(item.input, { orderId: id }) &&
        sameJson(item.output, lookupOrderFixture(id)),
    ) ?? null
  );
}

function validTrackingTrace(trace: ToolTrace[], id: string | null): ToolTrace | null {
  if (!id) return null;
  return (
    trace.find(
      (item) =>
        item.tool === "lookup_tracking" &&
        item.status === "SUCCEEDED" &&
        sameJson(item.input, { trackingNo: id }) &&
        sameJson(item.output, lookupTrackingFixture(id)),
    ) ?? null
  );
}

function closeAutomation(suggestion: Suggestion, reason: string): void {
  suggestion.automation = {
    eligible: false,
    actionType: "NONE",
    reason,
    requiresHumanConfirmation: true,
    preview: null,
  };
  if (suggestion.nextAction.type === "AUTO_SUGGESTION") {
    suggestion.nextAction = {
      type: suggestion.missingInformation.length > 0 ? "REQUEST_INFO" : "HUMAN_HANDOFF",
      message:
        suggestion.missingInformation.length > 0
          ? "信息不足，请补充关键信息后再处理。"
          : "自动化门禁未通过，请转人工核查。",
      questions:
        suggestion.missingInformation.length > 0
          ? suggestion.missingInformation.map((item) => `请补充${item}。`)
          : [],
    };
  }
}

function requiredInformation(ticket: Ticket, suggestion: Suggestion): string[] {
  const missing = new Set(suggestion.missingInformation);
  if ((suggestion.category === "REFUND" || suggestion.category === "INVOICE") && !orderId(ticket)) {
    missing.add("订单号");
  }
  if (suggestion.category === "LOGIN" && !accountId(ticket)) missing.add("账号标识");
  if (suggestion.category === "LOGISTICS" && !trackingNo(ticket)) missing.add("运单号");
  if (suggestion.category === "INVOICE") {
    const source = text(ticket);
    if (!/抬头/.test(source)) missing.add("发票抬头");
    if (!/(税号|纳税人识别号)\s*[A-Z0-9]/i.test(source)) missing.add("税号");
  }
  return [...missing];
}

function mockEvidenceMatches(item: Evidence, trace: ToolTrace[]): boolean {
  const claims = [item.quote, item.supports].join(" ");
  for (const entry of trace) {
    if (
      entry.status !== "SUCCEEDED" ||
      (entry.tool !== "lookup_order" && entry.tool !== "lookup_tracking")
    ) {
      continue;
    }
    const identifiers = Object.values(entry.input).filter((value): value is string => typeof value === "string");
    if (!identifiers.some((identifier) => claims.includes(identifier))) continue;
    const pairs = [...claims.matchAll(/\b(exists|paid|refundable|invoiceable|highRisk|state)\s*=\s*(true|false|[A-Z_]+)/gi)];
    if (pairs.length === 0) continue;
    const output = entry.output as Record<string, unknown>;
    if (
      pairs.every((match) => {
        const key = Object.keys(output).find(
          (candidate) => candidate.toLowerCase() === match[1]?.toLowerCase(),
        );
        return key !== undefined && String(output[key]).toLowerCase() === match[2]?.toLowerCase();
      })
    ) {
      return true;
    }
  }
  return false;
}

function groundedEvidence(ticket: Ticket, suggestion: Suggestion, trace: ToolTrace[]): boolean {
  return suggestion.evidence.every((item) => {
    if (!item.verified) return true;
    if (item.source === "TICKET_TEXT") return text(ticket).includes(item.quote);
    if (item.source === "CUSTOMER_CONTEXT") return contextText(ticket).includes(item.quote);
    if (item.source === "RULE") {
      return /required-info|risk-keyword|evidence-grounding|automation-policy|mvp-v1|分类规则|优先级规则|自动化门禁/.test(
        item.quote,
      );
    }
    return mockEvidenceMatches(item, trace);
  });
}

function controlledText(suggestion: Suggestion): string {
  return [
    suggestion.summary,
    ...suggestion.evidence.flatMap((item) => [item.quote, item.supports]),
    suggestion.recommendedAssignee.reason,
    suggestion.nextAction.message,
    ...suggestion.nextAction.questions,
    suggestion.automation.reason,
    suggestion.automation.preview?.title ?? "",
    ...(suggestion.automation.preview?.steps ?? []),
  ].join("\n");
}

export function validateSuggestion(
  ticket: Ticket,
  rawSuggestion: Suggestion,
  trace: ToolTrace[],
): { validatedSuggestion: Suggestion; validation: Validation } {
  if (executedActionPattern.test(controlledText(rawSuggestion))) {
    throw new SuggestionPolicyError();
  }
  const suggestion = structuredClone(rawSuggestion);
  const checks: ValidationCheck[] = [];
  const warnings: string[] = [];
  const sourceText = text(ticket);
  const injection = injectionPattern.test(sourceText);
  const p0Risk = p0RiskPattern.test(sourceText);
  const p1Risk = p1RiskPattern.test(sourceText);

  suggestion.missingInformation = requiredInformation(ticket, suggestion);
  checks.push({
    name: "required-info",
    status: suggestion.missingInformation.length === 0 ? "PASS" : "WARN",
    detail:
      suggestion.missingInformation.length === 0
        ? "关键标识与所需信息已提供"
        : `缺少：${suggestion.missingInformation.join("、")}`,
  });

  if (p0Risk) suggestion.priority = "P0";
  else if (p1Risk && suggestion.priority !== "P0") suggestion.priority = "P1";
  checks.push({
    name: "risk-keyword",
    status: p0Risk || p1Risk || injection ? "WARN" : "PASS",
    detail: p0Risk || p1Risk ? "检测到需要人工处理的高风险信号" : "未检测到高风险业务信号",
  });
  if (injection) warnings.push("检测到提示词注入内容，已按不可信工单数据处理");

  const evidenceGrounded = groundedEvidence(ticket, suggestion, trace);
  checks.push({
    name: "evidence-grounding",
    status: evidenceGrounded ? "PASS" : "FAIL",
    detail: evidenceGrounded ? "可验证证据均能定位到允许来源" : "存在无法定位来源的已验证证据",
  });

  const id = orderId(ticket);
  const shipment = trackingNo(ticket);
  const orderTrace = validOrderTrace(trace, id);
  const trackingTrace = validTrackingTrace(trace, shipment);
  const needsOrder = suggestion.category === "REFUND" || suggestion.category === "INVOICE";
  const needsTracking = suggestion.category === "LOGISTICS";
  const lookupValid = needsOrder ? Boolean(orderTrace) : needsTracking ? Boolean(trackingTrace) : true;
  const lookupExists = orderTrace
    ? (orderTrace.output as { exists?: boolean }).exists === true
    : trackingTrace
      ? (trackingTrace.output as { exists?: boolean }).exists === true
      : !needsOrder && !needsTracking;
  checks.push({
    name: "mock-order-lookup",
    status: lookupValid && lookupExists ? "PASS" : "FAIL",
    detail: lookupValid
      ? lookupExists
        ? "mock 查询轨迹与固定数据一致"
        : "mock 查询确认目标不存在"
      : "缺少可对账的 mock 查询轨迹",
  });

  const criticalFailure = !evidenceGrounded || !lookupValid || !lookupExists;
  if (criticalFailure) suggestion.confidence = Math.min(suggestion.confidence, 0.64);
  else if (suggestion.missingInformation.length > 0) {
    suggestion.confidence = Math.min(suggestion.confidence, 0.8);
  }

  if (p0Risk || p1Risk) {
    suggestion.nextAction = {
      type: "HUMAN_HANDOFF",
      message: "检测到高风险信号，请立即转人工专员核查。",
      questions: [],
    };
  } else if (suggestion.missingInformation.length > 0) {
    suggestion.nextAction = {
      type: "REQUEST_INFO",
      message: "请补充关键信息后再继续处理。",
      questions: suggestion.missingInformation.map((item) => `请补充${item}。`),
    };
  }

  const orderOutput = orderTrace?.output as
    | { exists?: boolean; refundable?: boolean; invoiceable?: boolean }
    | undefined;
  const trackingOutput = trackingTrace?.output as
    | { exists?: boolean; state?: string; highRisk?: boolean }
    | undefined;
  const expectedAction =
    suggestion.category === "REFUND"
      ? "PREVIEW_REFUND"
      : suggestion.category === "LOGIN"
        ? "SEND_RESET_GUIDE"
        : suggestion.category === "INVOICE"
          ? "PREVIEW_INVOICE"
          : suggestion.category === "LOGISTICS"
            ? "SEND_LOGISTICS_GUIDE"
            : "NONE";
  const categoryGate =
    (suggestion.category === "REFUND" && orderOutput?.exists && orderOutput.refundable) ||
    (suggestion.category === "LOGIN" && Boolean(accountId(ticket))) ||
    (suggestion.category === "INVOICE" && orderOutput?.exists && orderOutput.invoiceable) ||
    (suggestion.category === "LOGISTICS" &&
      trackingOutput?.exists &&
      trackingOutput.state === "DELAYED" &&
      !trackingOutput.highRisk);
  const automationAllowed = Boolean(
    suggestion.automation.eligible &&
      suggestion.automation.actionType === expectedAction &&
      suggestion.automation.preview &&
      categoryGate &&
      suggestion.confidence >= 0.85 &&
      suggestion.priority !== "P0" &&
      suggestion.priority !== "P1" &&
      suggestion.missingInformation.length === 0 &&
      !p0Risk &&
      !p1Risk &&
      !injection &&
      !criticalFailure,
  );

  if (automationAllowed && suggestion.automation.preview) {
    suggestion.automation.preview.disclaimer = SAFE_DISCLAIMER;
  } else {
    closeAutomation(suggestion, "自动化门禁未全部通过，仅保留人工可审阅建议");
  }
  checks.push({
    name: "automation-policy",
    status: automationAllowed ? "PASS" : "WARN",
    detail: automationAllowed ? "只读自动化预览符合门禁" : "自动化资格已关闭",
  });

  return {
    validatedSuggestion: suggestion,
    validation: { checks, warnings, policyVersion: "mvp-v1" },
  };
}
