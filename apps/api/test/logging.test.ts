import assert from "node:assert/strict";
import { test } from "node:test";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import { createDatabase, type Database } from "../src/db/client.js";
import { createLogger } from "../src/logging.js";

function capture() {
  const lines: string[] = [];
  const logger = createLogger({
    write: (line) => {
      lines.push(line);
    },
  });
  return {
    logger,
    records: () =>
      lines.flatMap((line) =>
        line
          .trim()
          .split("\n")
          .map((entry) => JSON.parse(entry)),
      ),
  };
}

function setup(check: Database["check"] = async () => {}) {
  const output = capture();
  const database = createDatabase(
    "postgresql://unused:unused@127.0.0.1/unused",
    output.logger,
  );
  const app = buildApp({
    database: { ...database, check },
    logger: output.logger,
  });
  return { app, ...output };
}

const eventId = "00000004-0000-4000-8000-000000000001";

test("requests receive unique server IDs correlated with structured completion logs", async (t) => {
  const { app, records } = setup();
  t.after(() => app.close());
  const responses = await Promise.all(
    [1, 2].map(() =>
      app.inject({
        method: "POST",
        url: `/bookings/${eventId}?private=query-secret`,
        headers: { "x-request-id": "untrusted-client-id" },
        payload: { ticketIds: [] },
      }),
    ),
  );
  const logs = records();
  assert.equal(logs.length, 2);
  assert.notEqual(
    responses[0]?.headers["x-request-id"],
    responses[1]?.headers["x-request-id"],
  );
  for (const response of responses) {
    assert.equal(response.statusCode, 501);
    const id = response.headers["x-request-id"];
    assert.match(String(id), /^[0-9a-f-]{36}$/);
    const log = logs.find((entry) => entry.reqId === id);
    assert.ok(log);
    assert.equal(log.event, "request.completed");
    assert.equal(log.method, "POST");
    assert.equal(log.route, "/bookings/:eventId");
    assert.equal(log.statusCode, 501);
    assert.equal(typeof log.durationMs, "number");
    assert.ok(log.durationMs >= 0);
    assert.equal(log.err, undefined);
  }
});

test("unexpected errors retain stack frames and causes in exactly one correlated error entry", async (t) => {
  const { app, records } = setup();
  t.after(() => app.close());
  app.get("/fail", async () => {
    throw new Error("outer private message", {
      cause: new TypeError("private cause"),
    });
  });
  const response = await app.inject("/fail");
  assert.equal(response.statusCode, 500);
  const errors = records().filter((entry) => entry.err);
  assert.equal(errors.length, 1);
  const [error] = errors;
  assert.equal(error.reqId, response.headers["x-request-id"]);
  assert.equal(error.level, 50);
  assert.equal(error.event, "request.failed");
  assert.equal(error.err.type, "Error");
  assert.match(error.err.stack, /logging.test.ts/);
  assert.equal(error.err.cause.type, "TypeError");
  assert.match(error.err.cause.stack, /logging.test.ts/);
  assert.equal(
    records().filter((entry) => entry.event === "request.completed").length,
    1,
  );
});

test("validation, expected errors and unmatched routes are distinguishable without error entries", async (t) => {
  const { app, records } = setup();
  t.after(() => app.close());
  app.get("/expected", async () => {
    throw Object.assign(new Error("expected"), { statusCode: 400 });
  });
  const responses = await Promise.all([
    app.inject("/events/not-a-uuid"),
    app.inject("/expected"),
    app.inject("/missing/private-path?token=private-query"),
  ]);
  assert.deepEqual(
    responses.map((response) => response.statusCode),
    [400, 400, 404],
  );
  const logs = records();
  assert.equal(logs.length, 3);
  assert.ok(
    logs.every((entry) => entry.level === 30 && entry.err === undefined),
  );
  assert.equal(
    logs.find((entry) => entry.statusCode === 404)?.route,
    "unmatched",
  );
  assert.ok(!JSON.stringify(logs).includes("private-"));
});

test("successful health checks are silent while readiness failures remain visible and correlated", async (t) => {
  let available = true;
  const { app, records } = setup(async () => {
    if (!available) throw new Error("offline");
  });
  t.after(() => app.close());
  for (const url of ["/health/live", "/health/ready"]) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 200);
    assert.ok(response.headers["x-request-id"]);
  }
  assert.deepEqual(records(), []);
  available = false;
  const response = await app.inject("/health/ready");
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { status: "unavailable" });
  const logs = records();
  assert.equal(logs.length, 2);
  assert.ok(
    logs.every((entry) => entry.reqId === response.headers["x-request-id"]),
  );
  assert.equal(logs.filter((entry) => entry.err).length, 1);
  assert.equal(logs[0].event, "database.readiness_failed");
  assert.equal(logs[1].statusCode, 503);
  assert.equal(logs[1].route, "/health/ready");
  available = true;
  await app.inject("/health/ready");
  assert.equal(records().length, 2);
});

test("default logs exclude headers, bodies, query values, concrete URLs and exception data", async (t) => {
  const { app, records } = setup();
  t.after(() => app.close());
  app.post("/private/:value", async () => {
    const cause = Object.assign(new Error("password=cause-secret"), {
      password: "property-secret",
    });
    throw Object.assign(
      new Error("Failed query: select 'sql-secret'\nparams: query-secret", {
        cause,
      }),
      {
        query: "select 'sql-secret'",
        params: ["params-secret"],
        connectionString: "postgresql://user:credential-secret@localhost/db",
      },
    );
  });
  await app.inject({
    method: "POST",
    url: "/private/path-secret?token=query-secret",
    headers: {
      authorization: "Bearer auth-secret",
      cookie: "session=cookie-secret",
      "x-request-id": "id-secret",
    },
    payload: { password: "body-secret" },
  });
  await app.inject({
    method: "POST",
    url: `/bookings/${eventId}`,
    payload: { ticketIds: ["validation-secret"], extra: "extra-secret" },
  });
  assert.ok(!JSON.stringify(records()).includes("-secret"));
});

test("idle PostgreSQL pool failures use structured logs outside any request", async () => {
  const { logger, records } = capture();
  const database = createDatabase(
    "postgresql://unused:credential-secret@127.0.0.1/unused",
    logger,
  );
  try {
    const pool = (database.orm as NodePgDatabase & { $client: Pool }).$client;
    pool.emit("error", new Error("connection-secret"));
    const logs = records();
    assert.equal(logs.length, 1);
    assert.equal(logs[0].event, "database.pool_failed");
    assert.equal(logs[0].level, 50);
    assert.match(logs[0].err.stack, /logging.test.ts/);
    assert.equal(logs[0].reqId, undefined);
    assert.ok(!JSON.stringify(logs).includes("-secret"));
  } finally {
    await database.close();
  }
});
