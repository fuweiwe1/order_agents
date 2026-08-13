import type { FastifyPluginAsync } from "fastify";
import { ZodError } from "zod";
import {
  ApiError,
  createTicketSchema,
  reviewSchema,
  statusUpdateSchema,
} from "../domain/schemas.js";
import type { TicketService } from "../services/ticket-service.js";

interface TicketRouteOptions {
  ticketService: TicketService;
}

export const registerTicketRoutes: FastifyPluginAsync<TicketRouteOptions> = async (app, options) => {
  app.post("/api/tickets", async (request, reply) => {
    try {
      const input = createTicketSchema.parse(request.body);
      return reply.code(201).send(options.ticketService.createTicket(input));
    } catch (error) {
      if (error instanceof ZodError) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "工单内容不符合要求",
          error.issues.map((issue) => ({
            field: issue.path.join(".") || "body",
            reason: issue.message,
          })),
        );
      }
      throw error;
    }
  });

  app.get("/api/tickets", async () => options.ticketService.listTickets());

  app.get<{ Params: { ticketId: string } }>("/api/tickets/:ticketId", async (request) =>
    options.ticketService.getTicketDetail(request.params.ticketId),
  );

  app.post<{ Params: { ticketId: string } }>(
    "/api/tickets/:ticketId/analyses",
    async (request, reply) =>
      reply.code(201).send(await options.ticketService.analyzeTicket(request.params.ticketId)),
  );

  app.get<{ Params: { ticketId: string } }>(
    "/api/tickets/:ticketId/analyses",
    async (request) => options.ticketService.listAnalyses(request.params.ticketId),
  );

  app.post<{ Params: { ticketId: string; analysisId: string } }>(
    "/api/tickets/:ticketId/analyses/:analysisId/reviews",
    async (request, reply) => {
      try {
        const input = reviewSchema.parse(request.body);
        return reply
          .code(201)
          .send(
            options.ticketService.reviewAnalysis(
              request.params.ticketId,
              request.params.analysisId,
              input,
            ),
          );
      } catch (error) {
        if (error instanceof ZodError) throw zodApiError(error, "审阅内容不符合要求");
        throw error;
      }
    },
  );

  app.patch<{ Params: { ticketId: string } }>(
    "/api/tickets/:ticketId/status",
    async (request) => {
      try {
        const input = statusUpdateSchema.parse(request.body);
        return options.ticketService.updateStatus(request.params.ticketId, input);
      } catch (error) {
        if (error instanceof ZodError) throw zodApiError(error, "状态更新内容不符合要求");
        throw error;
      }
    },
  );
};

function zodApiError(error: ZodError, message: string): ApiError {
  return new ApiError(
    400,
    "VALIDATION_ERROR",
    message,
    error.issues.map((issue) => ({
      field: issue.path.join(".") || "body",
      reason: issue.message,
    })),
  );
}
