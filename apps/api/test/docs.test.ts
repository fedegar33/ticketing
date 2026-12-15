import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../src/app.js";
import { createDatabase } from "../src/db/client.js";

function setup() {
  // No connection is opened: documentation must also work when PostgreSQL is offline.
  return buildApp({
    database: createDatabase("postgresql://unused:unused@127.0.0.1:1/unused"),
  });
}

test("Swagger UI, bootstrap and assets are served under /docs", async (t) => {
  const app = setup();
  t.after(() => app.close());
  const entry = await app.inject("/docs");
  assert.ok([200, 301, 302].includes(entry.statusCode));
  if (entry.statusCode !== 200) assert.equal(entry.headers.location, "/docs/");
  const html = await app.inject("/docs/");
  assert.equal(html.statusCode, 200);
  assert.match(html.headers["content-type"] ?? "", /text\/html/);
  assert.match(html.body, /swagger-ui/);
  for (const asset of [
    "swagger-ui.css",
    "swagger-ui-bundle.js",
    "swagger-initializer.js",
  ]) {
    const response = await app.inject(`/docs/static/${asset}`);
    assert.equal(response.statusCode, 200, asset);
    assert.ok(response.body.length > 0);
    if (asset === "swagger-initializer.js")
      assert.match(response.body, /url: resolveUrl\('\.\/json'\)/);
  }
});

test("generated OpenAPI covers every application route and response status", async (t) => {
  const app = setup();
  t.after(() => app.close());
  const response = await app.inject("/docs/json");
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["content-type"] ?? "", /application\/json/);
  const spec = response.json();
  assert.equal(spec.openapi, "3.0.3");
  assert.equal(spec.info.title, "Ticketing API");
  assert.deepEqual(Object.keys(spec.paths).sort(), [
    "/bookings/{eventId}",
    "/events/search",
    "/events/{eventId}",
    "/health/live",
    "/health/ready",
  ]);
  for (const [path, method, codes] of [
    ["/health/live", "get", ["200"]],
    ["/health/ready", "get", ["200", "503"]],
    ["/events/search", "get", ["200", "400", "500"]],
    ["/events/{eventId}", "get", ["200", "400", "404", "500"]],
    ["/bookings/{eventId}", "post", ["400", "501"]],
  ] as const) {
    const operation = spec.paths[path][method];
    assert.ok(operation.summary);
    assert.ok(operation.description);
    assert.deepEqual(Object.keys(operation.responses).sort(), [...codes]);
    for (const code of codes) {
      assert.ok(operation.responses[code].content["application/json"].schema);
    }
  }
  const ready = spec.paths["/health/ready"].get.responses;
  assert.deepEqual(
    ready["200"].content["application/json"].schema.properties.status.enum,
    ["ok"],
  );
  assert.deepEqual(
    ready["503"].content["application/json"].schema.properties.status.enum,
    ["unavailable"],
  );
});

test("search specification preserves validation, pagination and response contracts", async (t) => {
  const app = setup();
  t.after(() => app.close());
  const spec = (await app.inject("/docs/json")).json();
  const search = spec.paths["/events/search"].get;
  const parameters = new Map<
    string,
    {
      required: boolean;
      schema: {
        type: string;
        maxLength?: number;
        minLength?: number;
        format?: string;
        pattern?: string;
      };
    }
  >(search.parameters.map((p: { name: string }) => [p.name, p]));
  assert.deepEqual([...parameters.keys()].sort(), [
    "cursor",
    "end",
    "keyword",
    "pageSize",
    "start",
  ]);
  for (const param of parameters.values()) assert.equal(param.required, false);
  assert.equal(parameters.get("keyword")?.schema.maxLength, 200);
  assert.equal(parameters.get("start")?.schema.format, "date-time");
  assert.equal(parameters.get("end")?.schema.format, "date-time");
  assert.equal(parameters.get("pageSize")?.schema.type, "string");
  assert.equal(
    parameters.get("pageSize")?.schema.pattern,
    "^([1-9]|[1-4][0-9]|50)$",
  );
  assert.equal(parameters.get("cursor")?.schema.minLength, 1);
  assert.equal(parameters.get("cursor")?.schema.maxLength, 2048);
  assert.match(search.description, /startsAt ASC, id ASC/);
  assert.match(search.description, /defaults to 10/);
  assert.match(search.description, /same normalized keyword\/date filters/);
  const properties =
    search.responses["200"].content["application/json"].schema.properties;
  assert.equal(properties.nextCursor.type, "string");
  assert.equal(properties.nextCursor.nullable, true);
  assert.deepEqual(Object.keys(properties.items.items.properties).sort(), [
    "id",
    "name",
    "startsAt",
    "venue",
  ]);
  assert.deepEqual(
    Object.keys(properties.items.items.properties.venue.properties).sort(),
    ["address", "city", "country", "id", "name"],
  );
  const detail = spec.paths["/events/{eventId}"].get;
  const id = detail.parameters[0];
  assert.equal(id.in, "path");
  assert.equal(id.required, true);
  assert.ok(
    new RegExp(id.schema.pattern).test("00000004-0000-4000-8000-000000000001"),
  );
  assert.ok(!new RegExp(id.schema.pattern).test("invalid"));
  const event = detail.responses["200"].content["application/json"].schema;
  assert.deepEqual(event.required.sort(), [
    "description",
    "id",
    "name",
    "performers",
    "startsAt",
    "tickets",
    "venue",
  ]);
  assert.deepEqual(event.properties.performers.items.required, [
    "id",
    "name",
    "position",
  ]);
  const ticket = event.properties.tickets.items;
  assert.deepEqual(ticket.required, [
    "id",
    "section",
    "row",
    "seatNumber",
    "price",
    "currency",
    "availability",
  ]);
  assert.equal(ticket.properties.price.type, "integer");
  assert.equal(ticket.properties.price.minimum, 0);
  assert.equal(ticket.properties.currency.pattern, "^[A-Z]{3}$");
  assert.deepEqual(ticket.properties.availability.enum, ["available"]);
});

test("booking documentation and runtime retain the unimplemented shape-only contract", async (t) => {
  const app = setup();
  t.after(() => app.close());
  const spec = (await app.inject("/docs/json")).json();
  const booking = spec.paths["/bookings/{eventId}"].post;
  assert.match(booking.summary, /not implemented/);
  assert.match(booking.responses["501"].description, /not implemented/);
  assert.equal(booking.responses["200"], undefined);
  assert.equal(booking.requestBody.required, true);
  const body = booking.requestBody.content["application/json"].schema;
  assert.equal(body.additionalProperties, false);
  assert.deepEqual(body.required, ["ticketIds"]);
  assert.equal(body.properties.ticketIds.type, "array");
  assert.deepEqual(body.properties.ticketIds.items, { type: "string" });
  assert.equal(body.properties.ticketIds.minItems, undefined);
  for (const ticketIds of [[], ["arbitrary-string"]]) {
    const response = await app.inject({
      method: "POST",
      url: "/bookings/00000004-0000-4000-8000-000000000001",
      payload: { ticketIds },
    });
    assert.equal(response.statusCode, 501);
    assert.deepEqual(response.json(), {
      message: "Booking creation is not implemented",
    });
  }
  const invalid = await app.inject("/events/not-a-uuid");
  assert.equal(invalid.statusCode, 400);
  assert.deepEqual(Object.keys(invalid.json()).sort(), [
    "error",
    "message",
    "statusCode",
  ]);
  const badDates = await app.inject(
    "/events/search?start=2027-02-01T00:00:00Z&end=2027-01-01T00:00:00Z",
  );
  assert.equal(badDates.statusCode, 400);
  assert.deepEqual(badDates.json(), { message: "start must be before end" });
});
