import type { FastifyInstance } from "fastify";

export async function registerHealthRoutes(
  app: FastifyInstance,
  options: { agentConfigured: () => boolean | Promise<boolean> },
): Promise<void> {
  app.get("/health", async () => ({
    status: "ok" as const,
    agentConfigured: await options.agentConfigured(),
  }));
}
