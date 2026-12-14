import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const venues = pgTable("venues", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  country: text("country").notNull(),
});
export const performers = pgTable("performers", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
});
export const events = pgTable(
  "events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    startsAt: timestamp("starts_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    venueId: uuid("venue_id")
      .notNull()
      .references(() => venues.id),
  },
  (t) => [index("events_starts_at_id_idx").on(t.startsAt, t.id)],
);
export const eventPerformers = pgTable(
  "event_performers",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id),
    performerId: uuid("performer_id")
      .notNull()
      .references(() => performers.id),
    position: integer("position").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.performerId] }),
    unique("event_performers_position_unique").on(t.eventId, t.position),
    check("event_performers_position_nonnegative", sql`${t.position} >= 0`),
  ],
);
export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
});
export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id),
    section: text("section").notNull(),
    row: text("row").notNull(),
    seatNumber: text("seat_number").notNull(),
    price: integer("price").notNull(),
    currency: text("currency").notNull(),
  },
  (t) => [
    unique("tickets_event_seat_unique").on(
      t.eventId,
      t.section,
      t.row,
      t.seatNumber,
    ),
    check("tickets_price_nonnegative", sql`${t.price} >= 0`),
    check("tickets_currency_format", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);
