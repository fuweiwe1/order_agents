import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import type { PiAgentRunner, PiRunResult } from "../src/agent/contracts.js";
import type { Ticket } from "../src/domain/types.js";

export const validTicketInput = {
  title: "申请订单退款",
  description: "订单 ORD-1001 重复购买，希望取消并退款。",
  customerContext: { customerId: "C-100", orderId: "ORD-1001" },
};

export async function createTicket(app: FastifyInstance, body: object = validTicketInput) {
  const response = await app.inject({ method: "POST", url: "/api/tickets", payload: body });
  expect(response.statusCode).toBe(201);
  return response.json();
}

type ScriptedStep =
  | PiRunResult
  | Error
  | ((ticket: Ticket, signal: AbortSignal) => Promise<PiRunResult>);

export class ScriptedPiRunner implements PiAgentRunner {
  readonly name = "pi-agent-v1" as const;

  constructor(
    private readonly steps: ScriptedStep[],
    private readonly configured = true,
  ) {}

  async isConfigured(): Promise<boolean> {
    return this.configured;
  }

  async run(ticket: Ticket, signal: AbortSignal): Promise<PiRunResult> {
    const step = this.steps.shift();
    if (!step) throw new Error("script exhausted");
    if (step instanceof Error) throw step;
    return typeof step === "function" ? step(ticket, signal) : structuredClone(step);
  }
}
