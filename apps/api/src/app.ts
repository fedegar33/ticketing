import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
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

  app.register(swagger, {
    openapi: {
      openapi: "3.0.3",
      info: {
        title: "Ticketing API",
        version: "0.1.0",
        description:
          "Event discovery and inventory API. Booking creation is not implemented.",
      },
      tags: [
        { name: "Health", description: "Process and database health" },
        { name: "Events", description: "Event discovery and seat inventory" },
        {
          name: "Bookings",
          description: "Validation-only scaffold; no bookings are created",
        },
      ],
    },
  });
  app.register(swaggerUi, { routePrefix: "/docs" });
  // This scope boots after Swagger so its onRoute hook sees every application route.
  app.register(async (routes) => {
    const healthResponse = (status: string) => ({
      type: "object",
      required: ["status"],
      properties: { status: { type: "string", enum: [status] } },
    });
    routes.get(
      "/health/live",
      {
        schema: {
          tags: ["Health"],
          summary: "Check process liveness",
          description:
            "Always succeeds while the process serves requests; does not query the database.",
          response: { 200: healthResponse("ok") },
        },
      },
      async () => ({ status: "ok" }),
    );
    routes.get(
      "/health/ready",
      {
        schema: {
          tags: ["Health"],
          summary: "Check database readiness",
          description:
            "Checks database connectivity. Returns 503 when the database is unavailable without exposing connection errors.",
          response: {
            200: healthResponse("ok"),
            503: healthResponse("unavailable"),
          },
        },
      },
      async (request, reply) => {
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
      },
    );
    registerEventRoutes(routes, database.orm);
  });
  return app;
}
