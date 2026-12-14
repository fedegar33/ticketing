import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  eventPerformers,
  events,
  performers,
  tickets,
  users,
  venues,
} from "./schema.js";

export const seedId = (group: number, number: number) =>
  `${group.toString().padStart(8, "0")}-0000-4000-8000-${number.toString().padStart(12, "0")}`;

// Fixed IDs and dates make repeated runs safe and examples reproducible.
export async function seedDevelopment(db: NodePgDatabase) {
  await db.transaction(async (tx) => {
    await tx
      .insert(users)
      .values({
        id: seedId(1, 1),
        name: "Development User",
        email: "dev@example.test",
      })
      .onConflictDoNothing();
    await tx
      .insert(venues)
      .values(
        [1, 2].map((n) => ({
          id: seedId(2, n),
          name: n === 1 ? "River Arena" : "City Theatre",
          address: `${n} Main Street`,
          city: "Montevideo",
          country: "UY",
        })),
      )
      .onConflictDoNothing();
    await tx
      .insert(performers)
      .values(
        ["Aurora Ensemble", "Aurora Guests", "The Satellites"].map(
          (name, i) => ({ id: seedId(3, i + 1), name }),
        ),
      )
      .onConflictDoNothing();
    for (let n = 1; n <= 15; n++) {
      await tx
        .insert(events)
        .values({
          id: seedId(4, n),
          name: n === 1 ? "Opening Night" : `Live Session ${n}`,
          description: "Development concert with reserved seating.",
          startsAt: new Date(Date.UTC(2027, 0, Math.ceil(n / 3), 20)),
          venueId: seedId(2, (n % 2) + 1),
        })
        .onConflictDoNothing();
      await tx
        .insert(eventPerformers)
        .values(
          [1, 2, 3].map((p) => ({
            eventId: seedId(4, n),
            performerId: seedId(3, p),
            position: 3 - p,
          })),
        )
        .onConflictDoNothing();
      await tx
        .insert(tickets)
        .values(
          [1, 2, 3, 4].map((seat) => ({
            id: seedId(5, n * 10 + seat),
            eventId: seedId(4, n),
            section: seat <= 2 ? "Floor" : "Balcony",
            row: "A",
            seatNumber: String(seat),
            price: seat <= 2 ? 7500 : 5000,
            currency: "UYU",
          })),
        )
        .onConflictDoNothing();
    }
  });
}
