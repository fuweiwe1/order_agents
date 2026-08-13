import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { fileURLToPath } from "node:url";
import type { PiAgentRunner } from "./agent/contracts.js";
import { PiSdkRunner } from "./agent/pi-sdk-runner.js";
import { loadConfig, type AppConfig } from "./config.js";
import { ApiError } from "./domain/schemas.js";
import { InMemoryStore } from "./repositories/in-memory-store.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerTicketRoutes } from "./routes/tickets.js";
import { TicketService } from "./services/ticket-service.js";

export interface AppOptions {
  agentConfigured?: boolean;
  agentTimeoutMs?: number;
  config?: AppConfig;
  logger?: boolean;
  runner?: PiAgentRunner;
}

export async function createApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });
  const config = options.config ?? loadConfig();
  const runner = options.runner ?? new PiSdkRunner(config);
  const store = new InMemoryStore();
  const ticketService = new TicketService(
    store,
    runner,
    options.agentTimeoutMs ?? config.agentTimeoutMs,
  );

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ApiError) {
      const payload: {
        error: { code: string; message: string; details?: typeof error.details };
      } = { error: { code: error.code, message: error.message } };
      if (error.details) payload.error.details = error.details;
      return reply.code(error.statusCode).send(payload);
    }

    app.log.error(error);
    return reply.code(500).send({
      error: { code: "INTERNAL_ERROR", message: "服务暂时不可用" },
    });
  });

  await app.register(registerHealthRoutes, {
    agentConfigured: () => options.agentConfigured ?? runner.isConfigured(),
  });
  await app.register(registerTicketRoutes, { ticketService });
  await app.register(fastifyStatic, {
    root: fileURLToPath(new URL("./public", import.meta.url)),
    index: ["index.html"],
  });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({
        error: { code: "NOT_FOUND", message: "接口不存在" },
      });
    }
    return reply.code(404).send({ message: "Not Found" });
  });
  return app;
}
