import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createTicket, validTicketInput } from "./helpers.js";

describe("ticket API", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await createApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it("creates a trimmed NEW ticket at version one", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/tickets",
      payload: { ...validTicketInput, title: "  申请订单退款  " },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      title: "申请订单退款",
      description: validTicketInput.description,
      status: "NEW",
      version: 1,
      latestAnalysisId: null,
    });
    expect(response.json().id).toEqual(expect.any(String));
    expect(Date.parse(response.json().createdAt)).not.toBeNaN();
  });

  it.each([
    [{ title: "短", description: "这是一个长度足够的工单描述文本" }, "title"],
    [{ title: "有效标题", description: "123456789" }, "description"],
    [{ title: "   ", description: "这是一个长度足够的工单描述文本" }, "title"],
    [{ title: "有效标题" }, "description"],
  ])("rejects invalid create input %#", async (payload, field) => {
    const response = await app.inject({ method: "POST", url: "/api/tickets", payload });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("VALIDATION_ERROR");
    expect(response.json().error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field })]),
    );
  });

  it("lists newest tickets first without analysis history", async () => {
    const first = await createTicket(app, validTicketInput);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await createTicket(app, {
      title: "无法登录账号",
      description: "账号 ACC-100 忘记密码，现在无法正常登录。",
      customerContext: { accountId: "ACC-100" },
    });

    const response = await app.inject({ method: "GET", url: "/api/tickets" });

    expect(response.statusCode).toBe(200);
    expect(response.json().map((ticket: { id: string }) => ticket.id)).toEqual([second.id, first.id]);
    expect(response.json()[0]).not.toHaveProperty("analyses");
  });

  it("returns ticket detail and a safe not-found error", async () => {
    const ticket = await createTicket(app);

    const found = await app.inject({ method: "GET", url: `/api/tickets/${ticket.id}` });
    expect(found.statusCode).toBe(200);
    expect(found.json()).toEqual({ ticket, latestAnalysis: null, latestReview: null });

    const missing = await app.inject({ method: "GET", url: "/api/tickets/not-exist" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({
      error: { code: "NOT_FOUND", message: "工单不存在" },
    });
  });
});
