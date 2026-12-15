import { and, asc, eq, exists, gt, gte, ilike, lt, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { FastifyInstance } from "fastify";
import {
  eventPerformers,
  events,
  performers,
  tickets,
  venues,
} from "../db/schema.js";

import { errorResponse, messageResponse } from "../response-schemas.js";
import { eventResponse, searchResponse } from "./response-schemas.js";

interface SearchQuery {
  keyword?: string;
  start?: string;
  end?: string;
  pageSize?: string;
  cursor?: string;
}
interface Cursor {
  version: 1;
  filters: string;
  startsAt: string;
  id: string;
}
const uuidPattern =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const params = {
  type: "object",
  required: ["eventId"],
  properties: {
    eventId: {
      type: "string",
      pattern: uuidPattern,
      description: "Event UUID. Booking scaffold validates its shape only.",
    },
  },
};

function decodeCursor(value: string, filters: string): Cursor {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
    const buffer = Buffer.from(value, "base64url");
    if (buffer.toString("base64url") !== value) throw new Error();
    const cursor = JSON.parse(buffer.toString("utf8"));
    if (
      cursor.version !== 1 ||
      cursor.filters !== filters ||
      typeof cursor.id !== "string" ||
      !new RegExp(uuidPattern).test(cursor.id) ||
      typeof cursor.startsAt !== "string" ||
      new Date(cursor.startsAt).toISOString() !== cursor.startsAt ||
      Object.keys(cursor).sort().join() !== "filters,id,startsAt,version"
    )
      throw new Error();
    return cursor;
  } catch {
    throw Object.assign(
      new Error("Invalid cursor or cursor does not match the current filters"),
      { statusCode: 400 },
    );
  }
}

export function registerEventRoutes(app: FastifyInstance, db: NodePgDatabase) {
  app.get<{ Querystring: SearchQuery }>(
    "/events/search",
    {
      schema: {
        tags: ["Events"],
        summary: "Search events",
        description:
          "Matches literal event or performer name substrings, case-insensitively, after trimming keyword whitespace. Blank keywords match all events. Results include venue but no tickets, sorted by startsAt ASC, id ASC. Page size defaults to 10. Follow nextCursor with the same normalized keyword/date filters; page size may change. nextCursor is null on the last or empty page. Pagination reads current data without a snapshot. Unknown/repeated parameters, invalid dates, start >= end, malformed cursors and filter mismatches return 400. Validation errors include statusCode/error/message; handler validation errors may contain only message.",
        response: {
          200: searchResponse,
          400: {
            ...errorResponse,
            description: "Invalid query, date range or cursor.",
          },
          500: {
            ...errorResponse,
            description: "Unexpected server or database error.",
          },
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            keyword: {
              type: "string",
              maxLength: 200,
              description:
                "Literal substring of event or performer name; trimmed and case-insensitive.",
            },
            start: {
              type: "string",
              format: "date-time",
              description:
                "Inclusive start timestamp with timezone (RFC 3339). Must precede end.",
            },
            end: {
              type: "string",
              format: "date-time",
              description:
                "Exclusive end timestamp with timezone (RFC 3339). Encode timezone plus signs as %2B.",
            },
            pageSize: {
              type: "string",
              pattern: "^([1-9]|[1-4][0-9]|50)$",
              description:
                "Integer string from 1 to 50; defaults to 10 when omitted.",
            },
            cursor: {
              type: "string",
              minLength: 1,
              maxLength: 2048,
              description:
                "Opaque nextCursor from the previous page, bound to normalized keyword and date filters.",
            },
          },
        },
      },
    },
    async (request, reply) => {
      const query = request.query;
      const keyword = (query.keyword ?? "").trim().toLowerCase();
      const start = query.start ? new Date(query.start) : undefined;
      const end = query.end ? new Date(query.end) : undefined;
      if (
        (start && !Number.isFinite(start.getTime())) ||
        (end && !Number.isFinite(end.getTime()))
      )
        return reply.code(400).send({ message: "Invalid date filter" });
      if (start && end && start >= end)
        return reply.code(400).send({ message: "start must be before end" });
      const filters = JSON.stringify([
        keyword,
        start?.toISOString() ?? null,
        end?.toISOString() ?? null,
      ]);
      const cursor = query.cursor
        ? decodeCursor(query.cursor, filters)
        : undefined;
      if (
        cursor &&
        ((start && new Date(cursor.startsAt) < start) ||
          (end && new Date(cursor.startsAt) >= end))
      )
        return reply
          .code(400)
          .send({ message: "Cursor is outside the date filters" });
      const pageSize = Number(query.pageSize ?? 10);
      // Escape LIKE metacharacters so keywords match literal substrings.
      const pattern = `%${keyword.replace(/[\\%_]/g, "\\$&")}%`;
      const matchingPerformer = db
        .select({ id: sql`1` })
        .from(eventPerformers)
        .innerJoin(performers, eq(performers.id, eventPerformers.performerId))
        .where(
          and(
            eq(eventPerformers.eventId, events.id),
            ilike(performers.name, pattern),
          ),
        );
      const rows = await db
        .select({
          id: events.id,
          name: events.name,
          startsAt: events.startsAt,
          venue: venues,
        })
        .from(events)
        .innerJoin(venues, eq(venues.id, events.venueId))
        .where(
          and(
            keyword
              ? or(ilike(events.name, pattern), exists(matchingPerformer))
              : undefined,
            start ? gte(events.startsAt, start) : undefined,
            end ? lt(events.startsAt, end) : undefined,
            cursor
              ? or(
                  gt(events.startsAt, new Date(cursor.startsAt)),
                  and(
                    eq(events.startsAt, new Date(cursor.startsAt)),
                    gt(events.id, cursor.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(asc(events.startsAt), asc(events.id))
        .limit(pageSize + 1);
      const items = rows.slice(0, pageSize);
      const last = items.at(-1);
      return {
        items,
        nextCursor:
          rows.length > pageSize && last
            ? Buffer.from(
                JSON.stringify({
                  version: 1,
                  filters,
                  startsAt: last.startsAt.toISOString(),
                  id: last.id,
                } satisfies Cursor),
              ).toString("base64url")
            : null,
      };
    },
  );

  app.get<{ Params: { eventId: string } }>(
    "/events/:eventId",
    {
      schema: {
        tags: ["Events"],
        summary: "Get event details",
        description:
          "Returns venue, ordered performers and available priced seats. Availability does not guarantee a booking.",
        params,
        response: {
          200: eventResponse,
          400: { ...errorResponse, description: "Malformed event UUID." },
          404: { ...messageResponse, description: "Event not found." },
          500: {
            ...errorResponse,
            description: "Unexpected server or database error.",
          },
        },
      },
    },
    async (request, reply) => {
      const [result] = await db
        .select({ event: events, venue: venues })
        .from(events)
        .innerJoin(venues, eq(venues.id, events.venueId))
        .where(eq(events.id, request.params.eventId));
      if (!result) return reply.code(404).send({ message: "Event not found" });
      const cast = await db
        .select({
          id: performers.id,
          name: performers.name,
          position: eventPerformers.position,
        })
        .from(eventPerformers)
        .innerJoin(performers, eq(performers.id, eventPerformers.performerId))
        .where(eq(eventPerformers.eventId, result.event.id))
        .orderBy(asc(eventPerformers.position));
      const inventory = await db
        .select({
          id: tickets.id,
          section: tickets.section,
          row: tickets.row,
          seatNumber: tickets.seatNumber,
          price: tickets.price,
          currency: tickets.currency,
        })
        .from(tickets)
        .where(eq(tickets.eventId, result.event.id))
        .orderBy(
          asc(tickets.section),
          asc(tickets.row),
          asc(tickets.seatNumber),
          asc(tickets.id),
        );
      return {
        id: result.event.id,
        name: result.event.name,
        description: result.event.description,
        startsAt: result.event.startsAt,
        venue: result.venue,
        performers: cast,
        tickets: inventory.map((ticket) => ({
          ...ticket,
          availability: "available",
        })),
      };
    },
  );

  app.post(
    "/bookings/:eventId",
    {
      schema: {
        tags: ["Bookings"],
        summary: "Booking creation (not implemented)",
        description:
          "Validation-only scaffold. A valid UUID and ticketIds string array always return 501. Empty arrays and arbitrary string ticket IDs are accepted. No event/ticket existence checks, reservations, writes, holds, payments or confirmations occur. Invalid paths or bodies return 400; values are not coerced.",
        response: {
          400: {
            ...errorResponse,
            description: "Invalid event UUID or body shape.",
          },
          501: {
            ...messageResponse,
            description: "Booking creation is not implemented.",
          },
        },
        params,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["ticketIds"],
          properties: {
            ticketIds: {
              type: "array",
              description:
                "Shape-only contract: empty arrays and arbitrary strings are accepted; no UUID or existence validation.",
              items: { type: "string" },
            },
          },
        },
      },
    },
    async (_request, reply) =>
      reply.code(501).send({ message: "Booking creation is not implemented" }),
  );
}
