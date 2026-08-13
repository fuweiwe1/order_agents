import { z } from "zod";

const customerContextValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const createTicketSchema = z
  .object({
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().min(10).max(5000),
    customerContext: z.record(z.string(), customerContextValueSchema).optional().nullable(),
  })
  .strict();

export type CreateTicketInput = z.infer<typeof createTicketSchema>;

const evidenceSchema = z
  .object({
    source: z.enum(["TICKET_TEXT", "CUSTOMER_CONTEXT", "RULE", "MOCK_LOOKUP"]),
    quote: z.string().min(1),
    supports: z.string().min(1),
    verified: z.boolean(),
  })
  .strict();

const previewSchema = z
  .object({
    title: z.string().min(1),
    steps: z.array(z.string().min(1)).min(1),
    disclaimer: z.string().min(1),
  })
  .strict();

const automationSchema = z.discriminatedUnion("eligible", [
  z
    .object({
      eligible: z.literal(false),
      actionType: z.literal("NONE"),
      reason: z.string().min(1),
      requiresHumanConfirmation: z.literal(true),
      preview: z.null(),
    })
    .strict(),
  z
    .object({
      eligible: z.literal(true),
      actionType: z.enum([
        "SEND_RESET_GUIDE",
        "PREVIEW_REFUND",
        "PREVIEW_INVOICE",
        "SEND_LOGISTICS_GUIDE",
      ]),
      reason: z.string().min(1),
      requiresHumanConfirmation: z.literal(true),
      preview: previewSchema,
    })
    .strict(),
]);

const nextActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("AUTO_SUGGESTION"),
      message: z.string().min(1),
      questions: z.array(z.string().min(1)),
    })
    .strict(),
  z
    .object({
      type: z.literal("REQUEST_INFO"),
      message: z.string().min(1),
      questions: z.array(z.string().min(1)).min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal("HUMAN_HANDOFF"),
      message: z.string().min(1),
      questions: z.array(z.string().min(1)),
    })
    .strict(),
]);

export const suggestionSchema = z
  .object({
    category: z.enum(["REFUND", "LOGIN", "INVOICE", "LOGISTICS", "OTHER"]),
    priority: z.enum(["P0", "P1", "P2", "P3"]),
    summary: z.string().min(20).max(500),
    confidence: z
      .number()
      .min(0)
      .max(1)
      .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-8),
    evidence: z.array(evidenceSchema).min(1).max(8),
    recommendedAssignee: z
      .object({
        team: z.string().min(1),
        role: z.string().min(1),
        reason: z.string().min(1),
      })
      .strict(),
    missingInformation: z.array(z.string().min(1)),
    nextAction: nextActionSchema,
    automation: automationSchema,
  })
  .strict();

const reviewOverridesSchema = z
  .object({
    category: z.enum(["REFUND", "LOGIN", "INVOICE", "LOGISTICS", "OTHER"]).optional(),
    priority: z.enum(["P0", "P1", "P2", "P3"]).optional(),
    summary: z.string().min(20).max(500).optional(),
    recommendedAssignee: z
      .object({
        team: z.string().min(1),
        role: z.string().min(1),
        reason: z.string().min(1),
      })
      .strict()
      .optional(),
    missingInformation: z.array(z.string().min(1)).optional(),
    nextAction: nextActionSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "至少修改一个允许字段");

export const reviewSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("CONFIRM"),
      expectedTicketVersion: z.number().int().positive(),
      comment: z.string().min(3).max(500).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("MODIFY"),
      expectedTicketVersion: z.number().int().positive(),
      comment: z.string().min(3).max(500),
      overrides: reviewOverridesSchema,
    })
    .strict(),
]);

export type ReviewInput = z.infer<typeof reviewSchema>;

export const statusUpdateSchema = z
  .object({
    status: z.enum(["NEW", "ANALYZED", "NEEDS_INFO", "IN_PROGRESS", "RESOLVED", "CLOSED"]),
    expectedTicketVersion: z.number().int().positive(),
  })
  .strict();

export type StatusUpdateInput = z.infer<typeof statusUpdateSchema>;

export interface ApiErrorDetail {
  field: string;
  reason: string;
}

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: ApiErrorDetail[],
  ) {
    super(message);
    this.name = "ApiError";
  }
}
