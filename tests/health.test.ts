import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("GET /health", () => {
  it("starts without model API configuration", async () => {
    const app = await createApp({ agentConfigured: false });
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", agentConfigured: false });
    await app.close();
  });

  it("reports the injected agent configuration state", async () => {
    const app = await createApp({ agentConfigured: true });
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", agentConfigured: true });
    await app.close();
  });
});
