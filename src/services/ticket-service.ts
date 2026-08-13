import { randomUUID } from "node:crypto";
import type { PiAgentRunner, PiRunResult } from "../agent/contracts.js";
import { AgentInvalidOutputError, AgentUnavailableError } from "../agent/pi-sdk-runner.js";
import { SuggestionPolicyError, validateSuggestion } from "../analysis/validator.js";
import type { CreateTicketInput, ReviewInput, StatusUpdateInput } from "../domain/schemas.js";
import { ApiError, suggestionSchema } from "../domain/schemas.js";
import type { AnalysisRun, HumanReview, Ticket, TicketDetail, TicketStatus } from "../domain/types.js";
import { InMemoryStore } from "../repositories/in-memory-store.js";

export class TicketService {
  constructor(
    private readonly store: InMemoryStore,
    private readonly runner: PiAgentRunner,
    private readonly agentTimeoutMs: number,
  ) {}

  createTicket(input: CreateTicketInput): Ticket {
    const now = new Date().toISOString();
    return this.store.createTicket({
      id: randomUUID(),
      title: input.title,
      description: input.description,
      customerContext: input.customerContext ?? null,
      status: "NEW",
      version: 1,
      latestAnalysisId: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  listTickets(): Ticket[] {
    return this.store
      .listTickets()
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  getTicketDetail(ticketId: string): TicketDetail {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) {
      throw new ApiError(404, "NOT_FOUND", "工单不存在");
    }

    const latestAnalysis = this.store
      .listAnalyses(ticketId)
      .filter((analysis) => analysis.state === "SUCCEEDED")
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null;
    const latestReview = this.store
      .listReviews(ticketId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null;

    return { ticket, latestAnalysis, latestReview };
  }

  listAnalyses(ticketId: string): AnalysisRun[] {
    if (!this.store.getTicket(ticketId)) {
      throw new ApiError(404, "NOT_FOUND", "工单不存在");
    }
    return this.store
      .listAnalyses(ticketId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async analyzeTicket(ticketId: string): Promise<AnalysisRun> {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new ApiError(404, "NOT_FOUND", "工单不存在");
    if (ticket.status === "CLOSED") {
      throw new ApiError(409, "TICKET_CLOSED", "已关闭工单不能重新分析");
    }

    let result: PiRunResult | null = null;
    let timedOut = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.agentTimeoutMs);
    const timeoutFailure = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(new DOMException("analysis timed out", "AbortError")),
        { once: true },
      );
    });

    try {
      const agentOperation = (async () => {
        if (!(await this.runner.isConfigured())) throw new AgentUnavailableError();
        return this.runner.run(ticket, controller.signal);
      })();
      result = await Promise.race([agentOperation, timeoutFailure]);
      if (controller.signal.aborted) throw new DOMException("analysis timed out", "AbortError");

      const parsed = suggestionSchema.safeParse(result.rawSuggestion);
      if (!parsed.success) throw new AgentInvalidOutputError();
      const { validatedSuggestion, validation } = validateSuggestion(
        ticket,
        parsed.data,
        result.toolTrace,
      );
      const currentTicket = this.store.getTicket(ticketId);
      if (!currentTicket || currentTicket.version !== ticket.version || currentTicket.status === "CLOSED") {
        throw new AnalysisVersionConflictError();
      }
      const createdAt = new Date().toISOString();
      const analysis: AnalysisRun = {
        id: randomUUID(),
        ticketId,
        state: "SUCCEEDED",
        analyzer: "pi-agent-v1",
        model: result.model,
        toolTrace: structuredClone(result.toolTrace),
        rawSuggestion: structuredClone(parsed.data),
        validatedSuggestion,
        validation,
        error: null,
        createdAt,
      };
      this.store.addAnalysis(analysis);
      this.store.replaceTicket({
        ...currentTicket,
        status:
          currentTicket.status === "NEW" || currentTicket.status === "NEEDS_INFO"
            ? "ANALYZED"
            : currentTicket.status,
        version: currentTicket.version + 1,
        latestAnalysisId: analysis.id,
        updatedAt: createdAt,
      });
      return analysis;
    } catch (error) {
      const failure = this.mapAnalysisFailure(error, timedOut || controller.signal.aborted);
      const failed: AnalysisRun = {
        id: randomUUID(),
        ticketId,
        state: "FAILED",
        analyzer: "pi-agent-v1",
        model: result?.model ?? null,
        toolTrace: result ? structuredClone(result.toolTrace) : [],
        rawSuggestion: null,
        validatedSuggestion: null,
        validation: null,
        error: { code: failure.code, message: failure.message },
        createdAt: new Date().toISOString(),
      };
      this.store.addAnalysis(failed);
      throw new ApiError(failure.statusCode, failure.code, failure.message);
    } finally {
      clearTimeout(timer);
    }
  }

  reviewAnalysis(ticketId: string, analysisId: string, input: ReviewInput): HumanReview {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new ApiError(404, "NOT_FOUND", "工单不存在");
    if (ticket.status === "CLOSED") {
      throw new ApiError(409, "TICKET_CLOSED", "已关闭工单不能审阅");
    }
    if (ticket.version !== input.expectedTicketVersion) {
      throw new ApiError(409, "VERSION_CONFLICT", "工单已被其他操作更新，请刷新后重试");
    }
    const analysis = this.store
      .listAnalyses(ticketId)
      .find((item) => item.id === analysisId && item.state === "SUCCEEDED");
    if (!analysis?.validatedSuggestion) {
      throw new ApiError(404, "NOT_FOUND", "可审阅的分析不存在");
    }

    const base = structuredClone(analysis.validatedSuggestion);
    let finalDecision = base;
    const changes: Record<string, unknown> = {};
    if (input.action === "MODIFY") {
      for (const [field, after] of Object.entries(input.overrides)) {
        const before = base[field as keyof typeof base];
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          changes[field] = { before: structuredClone(before), after: structuredClone(after) };
        }
      }
      const merged = { ...base, ...structuredClone(input.overrides) };
      try {
        finalDecision = validateSuggestion(ticket, merged, analysis.toolTrace).validatedSuggestion;
      } catch (error) {
        if (error instanceof SuggestionPolicyError) {
          throw new ApiError(400, "VALIDATION_ERROR", "人工修改不能声称已执行真实业务动作");
        }
        throw error;
      }
    }

    const createdAt = new Date().toISOString();
    const review: HumanReview = {
      id: randomUUID(),
      ticketId,
      analysisId,
      action: input.action,
      finalDecision,
      changes,
      comment: input.comment ?? null,
      createdAt,
    };
    this.store.addReview(review);
    this.store.replaceTicket({
      ...ticket,
      version: ticket.version + 1,
      updatedAt: createdAt,
    });
    return review;
  }

  updateStatus(ticketId: string, input: StatusUpdateInput): Ticket {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new ApiError(404, "NOT_FOUND", "工单不存在");
    if (ticket.status === "CLOSED") {
      throw new ApiError(409, "TICKET_CLOSED", "已关闭工单不能更新");
    }
    if (ticket.version !== input.expectedTicketVersion) {
      throw new ApiError(409, "VERSION_CONFLICT", "工单已被其他操作更新，请刷新后重试");
    }
    if (!allowedTransitions[ticket.status].includes(input.status)) {
      throw new ApiError(409, "INVALID_TRANSITION", "不允许的工单状态转换");
    }
    return this.store.replaceTicket({
      ...ticket,
      status: input.status,
      version: ticket.version + 1,
      updatedAt: new Date().toISOString(),
    });
  }

  private mapAnalysisFailure(
    error: unknown,
    timedOut: boolean,
  ): { statusCode: number; code: string; message: string } {
    if (timedOut || (error instanceof DOMException && error.name === "AbortError")) {
      return { statusCode: 504, code: "AGENT_TIMEOUT", message: "Agent 分析超时，请重试" };
    }
    if (error instanceof AgentUnavailableError) {
      return { statusCode: 503, code: "AGENT_UNAVAILABLE", message: "Agent 模型 API 尚未配置" };
    }
    if (error instanceof AgentInvalidOutputError) {
      return { statusCode: 502, code: "AGENT_INVALID_OUTPUT", message: "Agent 返回的分析格式无效" };
    }
    if (error instanceof SuggestionPolicyError) {
      return { statusCode: 502, code: "AGENT_INVALID_OUTPUT", message: "Agent 返回的分析格式无效" };
    }
    if (error instanceof AnalysisVersionConflictError) {
      return { statusCode: 409, code: "VERSION_CONFLICT", message: "分析期间工单已被更新，请重试" };
    }
    return { statusCode: 502, code: "AGENT_FAILED", message: "Agent 分析失败，请稍后重试" };
  }
}

const allowedTransitions: Record<TicketStatus, TicketStatus[]> = {
  NEW: ["ANALYZED", "NEEDS_INFO", "IN_PROGRESS", "CLOSED"],
  ANALYZED: ["NEEDS_INFO", "IN_PROGRESS", "RESOLVED", "CLOSED"],
  NEEDS_INFO: ["ANALYZED", "IN_PROGRESS", "CLOSED"],
  IN_PROGRESS: ["NEEDS_INFO", "RESOLVED", "CLOSED"],
  RESOLVED: ["IN_PROGRESS", "CLOSED"],
  CLOSED: [],
};

class AnalysisVersionConflictError extends Error {
  constructor() {
    super("ticket changed during analysis");
    this.name = "AnalysisVersionConflictError";
  }
}
