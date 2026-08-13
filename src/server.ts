import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await createApp({ config, logger: true });
  await app.listen({ host: "127.0.0.1", port: config.port });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "startup failed");
  process.exitCode = 1;
});
