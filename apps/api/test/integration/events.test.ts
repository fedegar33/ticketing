import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { buildApp } from "../../src/app.js";
import { createDatabase } from "../../src/db/client.js";
import {
  eventPerformers,
  events,
  tickets,
  users,
} from "../../src/db/schema.js";
import { seedDevelopment, seedId } from "../../src/db/seed-data.js";

// Explicitly opt in: migrations and seed must only target a dedicated test database.
const url = process.env.TEST_DATABASE_URL;
if (!url)
  throw new Error(
    "TEST_DATABASE_URL must point to a dedicated, empty test database",
  );
const database = createDatabase(url);
const app = buildApp({ database });
before(async () => {
  await migrate(database.orm, { migrationsFolder: "./drizzle" });
  await seedDevelopment(database.orm);
  await seedDevelopment(database.orm);
});
after(() => app.close());

const search = async (query = "") => {
  const response = await app.inject(
    `/events/search${query ? `?${query}` : ""}`,
  );
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
};

test("seed is repeatable and includes development user, inventory and tied start times", async () => {
  assert.equal((await database.orm.select().from(events)).length, 15);
  assert.equal((await database.orm.select().from(tickets)).length, 60);
  assert.equal(
    (await database.orm.select().from(users))[0]?.email,
    "dev@example.test",
  );
});

test("event details include venue, ordered performers and available priced seats", async () => {
  const response = await app.inject(`/events/${seedId(4, 1)}`);
  assert.equal(response.statusCode, 200);
  const event = response.json();
  assert.equal(event.name, "Opening Night");
  assert.equal(event.startsAt, "2027-01-01T20:00:00.000Z");
  assert.equal(event.venue.city, "Montevideo");
  assert.deepEqual(
    event.performers.map((p: { name: string }) => p.name),
    ["The Satellites", "Aurora Guests", "Aurora Ensemble"],
  );
  assert.equal(event.tickets.length, 4);
  assert.deepEqual(
    event.tickets.find((t: { id: string }) => t.id === seedId(5, 11)),
    {
      id: seedId(5, 11),
      section: "Floor",
      row: "A",
      seatNumber: "1",
      price: 7500,
      currency: "UYU",
      availability: "available",
    },
  );
});

test("documented response schemas preserve complete search and detail payloads", async () => {
  const venue = {
    id: seedId(2, 2),
    name: "City Theatre",
    address: "2 Main Street",
    city: "Montevideo",
    country: "UY",
  };
  const summary = {
    id: seedId(4, 1),
    name: "Opening Night",
    startsAt: "2027-01-01T20:00:00.000Z",
    venue,
  };
  assert.deepEqual(await search("keyword=Opening"), {
    items: [summary],
    nextCursor: null,
  });
  const response = await app.inject(`/events/${seedId(4, 1)}`);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    ...summary,
    description: "Development concert with reserved seating.",
    performers: [
      { id: seedId(3, 3), name: "The Satellites", position: 0 },
      { id: seedId(3, 2), name: "Aurora Guests", position: 1 },
      { id: seedId(3, 1), name: "Aurora Ensemble", position: 2 },
    ],
    tickets: [3, 4, 1, 2].map((seat) => ({
      id: seedId(5, 10 + seat),
      section: seat <= 2 ? "Floor" : "Balcony",
      row: "A",
      seatNumber: String(seat),
      price: seat <= 2 ? 7500 : 5000,
      currency: "UYU",
      availability: "available",
    })),
  });
  const missing = await app.inject(`/events/${seedId(4, 99)}`);
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(missing.json(), { message: "Event not found" });
});

test("missing events return 404 and invalid identifiers return 400", async () => {
  assert.equal((await app.inject(`/events/${seedId(4, 99)}`)).statusCode, 404);
  assert.equal((await app.inject("/events/not-a-uuid")).statusCode, 400);
});

test("search matches event or performer names case-insensitively without duplicates or tickets", async () => {
  assert.equal((await search("keyword=oPeNiNg")).items[0].id, seedId(4, 1));
  const page = await search("keyword=AURORA&pageSize=50");
  assert.equal(page.items.length, 15);
  assert.equal(new Set(page.items.map((e: { id: string }) => e.id)).size, 15);
  assert.ok(page.items.every((e: object) => !("tickets" in e)));
  assert.equal(page.nextCursor, null);
  assert.deepEqual(await search("keyword=absent"), {
    items: [],
    nextCursor: null,
  });
  assert.equal((await search("keyword=%25")).items.length, 0);
  assert.equal((await search("keyword=_")).items.length, 0);
});

test("date filtering includes start and excludes end, including timezone offsets", async () => {
  const page = await search(
    "start=2027-01-01T17%3A00%3A00-03%3A00&end=2027-01-02T20%3A00%3A00Z",
  );
  assert.deepEqual(
    page.items.map((e: { id: string }) => e.id),
    [1, 2, 3].map((n) => seedId(4, n)),
  );
  assert.equal((await search("end=2027-01-01T20:00:00Z")).items.length, 0);
  assert.equal((await search("start=2027-01-05T20:00:00Z")).items.length, 3);
});

test("default page size is ten and final page has a null cursor", async () => {
  const first = await search();
  assert.equal(first.items.length, 10);
  assert.equal(typeof first.nextCursor, "string");
  const last = await search(`cursor=${first.nextCursor}`);
  assert.equal(last.items.length, 5);
  assert.equal(last.nextCursor, null);
});

test("composite cursor traverses identical timestamps without skips or duplicates", async () => {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const page = await search(
      `keyword=aurora&pageSize=2${cursor ? `&cursor=${cursor}` : ""}`,
    );
    ids.push(...page.items.map((e: { id: string }) => e.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(
    ids,
    Array.from({ length: 15 }, (_, i) => seedId(4, i + 1)),
  );
});

test("malformed parameters and cursors return 400", async () => {
  for (const query of [
    "pageSize=0",
    "pageSize=51",
    "pageSize=1.5",
    "pageSize=abc",
    "pageSize=",
    "pageSize=1&pageSize=2",
    "start=tomorrow",
    "start=2027-01-01T20:00:60Z",
    "end=2027-01-01T20:00:60Z",
    "start=2027-02-30T20:00:00Z",
    "start=2027-01-01",
    "end=bad",
    "start=2027-02-01T00:00:00Z&end=2027-01-01T00:00:00Z",
    "start=2027-01-01T00:00:00Z&end=2027-01-01T00:00:00Z",
    "keyword=a&keyword=b",
    "unknown=value",
    "cursor=",
    "cursor=!!!",
    "cursor=e30",
    `cursor=${Buffer.from('{"version":1}').toString("base64url")}`,
  ]) {
    const response = await app.inject(`/events/search?${query}`);
    assert.equal(response.statusCode, 400, `${query}: ${response.body}`);
  }
});

test("cursors are bound to normalized keyword and date filters", async () => {
  const filters =
    "keyword=aurora&start=2027-01-01T20:00:00Z&end=2027-01-06T20:00:00Z";
  const { nextCursor } = await search(`${filters}&pageSize=1`);
  for (const query of [
    "keyword=other",
    "keyword=aurora",
    `${filters.replace("06", "05")}`,
    `${filters.replace("01T", "02T")}`,
  ]) {
    assert.equal(
      (await app.inject(`/events/search?${query}&cursor=${nextCursor}`))
        .statusCode,
      400,
    );
  }
  assert.equal(
    (
      await search(
        `${filters.replace("aurora", "AURORA")}&cursor=${nextCursor}`,
      )
    ).items[0].id,
    seedId(4, 2),
  );
  for (const patch of [
    { startsAt: "invalid" },
    { id: "invalid" },
    { version: 2 },
    { extra: true },
  ]) {
    const malformed = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(nextCursor, "base64url").toString()),
        ...patch,
      }),
    ).toString("base64url");
    assert.equal(
      (await app.inject(`/events/search?${filters}&cursor=${malformed}`))
        .statusCode,
      400,
    );
  }
});

test("booking validates exactly string-array shape and performs no writes", async () => {
  const before = await database.orm.select().from(tickets);
  for (const payload of [
    { ticketIds: [seedId(5, 11)] },
    { ticketIds: [] },
    { ticketIds: ["future-ticket"] },
  ]) {
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: `/bookings/${seedId(4, 1)}`,
          payload,
        })
      ).statusCode,
      501,
    );
  }
  for (const payload of [
    {},
    { ticketIds: "one" },
    { ticketIds: [1] },
    { ticketIds: [null] },
    { ticketIds: null },
    { ticketIds: [], extra: true },
    [],
  ]) {
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: `/bookings/${seedId(4, 1)}`,
          payload,
        })
      ).statusCode,
      400,
    );
  }
  assert.equal(
    (await app.inject({ method: "POST", url: `/bookings/${seedId(4, 1)}` }))
      .statusCode,
    400,
  );
  assert.deepEqual(await database.orm.select().from(tickets), before);
});

test("database prevents duplicate seats, invalid prices, currencies and performer positions", async () => {
  const [ticket] = await database.orm
    .select()
    .from(tickets)
    .where(eq(tickets.id, seedId(5, 11)));
  assert.ok(ticket);
  await assert.rejects(
    database.orm.insert(tickets).values({ ...ticket, id: seedId(5, 999) }),
  );
  for (const patch of [
    { price: -1 },
    { currency: "usd" },
    { eventId: seedId(4, 99) },
  ]) {
    await assert.rejects(
      database.orm
        .insert(tickets)
        .values({ ...ticket, id: seedId(5, 999), seatNumber: "99", ...patch }),
    );
  }
  await assert.rejects(
    database.orm
      .update(eventPerformers)
      .set({ position: 0 })
      .where(eq(eventPerformers.performerId, seedId(3, 1))),
  );
  await assert.rejects(
    database.orm
      .update(eventPerformers)
      .set({ position: -1 })
      .where(eq(eventPerformers.performerId, seedId(3, 1))),
  );
  assert.equal(
    (
      await database.orm.execute(
        sql`select count(*)::int as count from tickets`,
      )
    ).rows[0]?.count,
    60,
  );
});
