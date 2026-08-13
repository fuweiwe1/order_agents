import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("safe browser workbench", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await createApp({ agentConfigured: false });
  });
  afterEach(async () => app.close());

  it.each([
    ["/", "text/html"],
    ["/app.js", "javascript"],
    ["/styles.css", "text/css"],
  ])("serves %s", async (url, contentType) => {
    const response = await app.inject({ method: "GET", url });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain(contentType);
  });

  it("renders dynamic values with DOM text APIs only", async () => {
    const response = await app.inject({ method: "GET", url: "/app.js" });
    const source = response.body;

    expect(source).toContain("textContent");
    expect(source).toContain("createElement");
    expect(source).toContain("addEventListener");
    expect(source).not.toMatch(/\.innerHTML\s*=/);
    expect(source).not.toContain("insertAdjacentHTML");
    expect(source).not.toContain("document.write");
  });

  it("stores hostile markup as an inert ticket string", async () => {
    const attack = '<img src=x onerror="globalThis.pwned=true">';
    const created = await app.inject({
      method: "POST",
      url: "/api/tickets",
      payload: {
        title: "恶意内容测试",
        description: `用户提交了恶意字符串但必须按纯文本展示：${attack}`,
      },
    });
    expect(created.statusCode).toBe(201);

    const detail = await app.inject({
      method: "GET",
      url: `/api/tickets/${created.json().id}`,
    });
    expect(detail.json().ticket.description).toContain(attack);
  });

  it("returns a JSON error for unknown API routes", async () => {
    const response = await app.inject({ method: "GET", url: "/api/not-exist" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: { code: "NOT_FOUND", message: "接口不存在" },
    });
  });

  it("includes complete AI and human decision fields", async () => {
    const [html, script] = await Promise.all([
      app.inject({ method: "GET", url: "/" }),
      app.inject({ method: "GET", url: "/app.js" }),
    ]);

    expect(html.body).toContain('id="review-category"');
    expect(html.body).toContain('id="review-assignee-team"');
    expect(html.body).toContain('id="review-assignee-role"');
    expect(html.body).toContain('id="review-assignee-reason"');
    expect(script.body).toContain("recommendedAssignee.role");
    expect(script.body).toContain("missingInformation");
    expect(script.body).toContain("nextAction.questions");
    expect(script.body).toContain("review.finalDecision");
    expect(script.body).toContain("review.changes");
  });
});
