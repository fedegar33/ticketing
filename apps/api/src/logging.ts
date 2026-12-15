import { randomUUID } from "node:crypto";
import { type FastifyInstance, LogController } from "fastify";
import { type DestinationStream, pino } from "pino";

// Exception messages (including SQL wrappers) can contain credentials or query
// values. Keep error types and stack frames, but omit messages and custom fields.
function serializeError(error: unknown, seen = new Set<unknown>()): unknown {
  if (!(error instanceof Error)) return { type: "UnknownError" };
  if (seen.has(error)) return { type: "CircularCause" };
  seen.add(error);
  return {
    type: error.constructor.name,
    stack: error.stack
      ?.split("\n")
      .filter((line) => /^\s+at /.test(line))
      .join("\n"),
    ...(error.cause === undefined
      ? {}
      : { cause: serializeError(error.cause, seen) }),
  };
}

export function createLogger(stream?: DestinationStream) {
  return pino(
    {
      level: "info",
      serializers: {
        err: (error: unknown) => serializeError(error),
        req: (request) => ({ method: request.method }),
        res: (reply) => ({ statusCode: reply.statusCode }),
      },
      redact: {
        paths: [
          "headers",
          "body",
          "query",
          "url",
          "connectionString",
          "password",
          "authorization",
          "cookie",
          "req.headers",
          "req.body",
          "req.query",
          "req.url",
        ],
        remove: true,
      },
    },
    stream,
  );
}

export const requestLoggingOptions = {
  genReqId: () => randomUUID(),
  requestIdHeader: false,
  logController: new LogController({ disableRequestLogging: true }),
} as const;

export function registerRequestLogging(app: FastifyInstance) {
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });
  app.addHook("onError", async (request, _reply, error) => {
    if (error.statusCode && error.statusCode < 500) return;
    request.log.error(
      { event: "request.failed", err: error },
      "Unexpected request error",
    );
  });
  app.addHook("onResponse", async (request, reply) => {
    const route = request.is404 ? "unmatched" : request.routeOptions.url;
    if (
      reply.statusCode < 400 &&
      (route === "/health/live" || route === "/health/ready")
    )
      return;
    const fields = {
      event: "request.completed",
      method: request.method,
      route,
      statusCode: reply.statusCode,
      durationMs: reply.elapsedTime,
    };
    if (reply.statusCode >= 500) {
      request.log.warn(fields, "Request completed");
    } else {
      request.log.info(fields, "Request completed");
    }
  });
}
