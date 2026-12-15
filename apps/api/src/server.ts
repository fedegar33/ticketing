import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { readConfig } from "./config.js";
import { createDatabase } from "./db/client.js";
import { createLogger } from "./logging.js";

const logger = createLogger();
let app: FastifyInstance | undefined;
let closing = false;

async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  logger.info({ event: "server.stopping", signal }, "Server stopping");
  try {
    await app?.close();
    logger.info({ event: "server.stopped" }, "Server stopped");
  } catch (error) {
    logger.error(
      { event: "server.shutdown_failed", err: error },
      "Server shutdown failed",
    );
    process.exitCode = 1;
  }
}

try {
  const config = readConfig();
  app = buildApp({
    database: createDatabase(config.databaseUrl, logger),
    logger,
  });
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  await app.listen({ host: config.host, port: config.port });
  logger.info(
    { event: "server.started", host: config.host, port: config.port },
    "Server started",
  );
} catch (error) {
  logger.error(
    { event: "server.startup_failed", err: error },
    "Server startup failed",
  );
  process.exitCode = 1;
  await shutdown("startup_failure");
}
