import Fastify, { type FastifyBaseLogger } from "fastify";
import type { Database } from "./db/client.js";
import { registerEventRoutes } from "./events/routes.js";
import {
  createLogger,
  registerRequestLogging,
  requestLoggingOptions,
} from "./logging.js";

export function buildApp({
  database,
  logger = false,
}: {
  database: Database;
  logger?: boolean | FastifyBaseLogger;
}) {
  const app = Fastify({
    ...(logger
      ? { loggerInstance: logger === true ? createLogger() : logger }
      : { logger: false }),
    ...requestLoggingOptions,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  registerRequestLogging(app);
  app.addHook("onClose", async () => database.close());

  app.get("/health/live", async () => ({ status: "ok" }));
  app.get("/health/ready", async (request, reply) => {
    try {
      await database.check();
      return { status: "ok" };
    } catch (error) {
      request.log.warn(
        { event: "database.readiness_failed", err: error },
        "Database readiness check failed",
      );
      return reply.code(503).send({ status: "unavailable" });
    }
  });
  registerEventRoutes(app, database.orm);
  return app;
}
