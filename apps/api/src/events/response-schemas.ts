// Response contracts mirror the public payloads; database-only fields stay private.
const uuid = { type: "string", format: "uuid" };
const text = { type: "string" };
const startsAt = { type: "string", format: "date-time" };
const venue = {
  type: "object",
  required: ["id", "name", "address", "city", "country"],
  properties: {
    id: uuid,
    name: text,
    address: text,
    city: text,
    country: text,
  },
};
const summary = { id: uuid, name: text, startsAt, venue };

export const searchResponse = {
  type: "object",
  required: ["items", "nextCursor"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        required: Object.keys(summary),
        properties: summary,
      },
    },
    nextCursor: {
      type: ["string", "null"],
      description:
        "Opaque continuation token, or null when no more results exist.",
    },
  },
};

export const eventResponse = {
  type: "object",
  required: [...Object.keys(summary), "description", "performers", "tickets"],
  properties: {
    ...summary,
    description: text,
    performers: {
      type: "array",
      description: "Performers ordered by position ascending.",
      items: {
        type: "object",
        required: ["id", "name", "position"],
        properties: {
          id: uuid,
          name: text,
          position: { type: "integer", minimum: 0 },
        },
      },
    },
    tickets: {
      type: "array",
      description: "Seats ordered by section, row, seat number, then ID.",
      items: {
        type: "object",
        required: [
          "id",
          "section",
          "row",
          "seatNumber",
          "price",
          "currency",
          "availability",
        ],
        properties: {
          id: uuid,
          section: text,
          row: text,
          seatNumber: text,
          price: {
            type: "integer",
            minimum: 0,
            description:
              "Price in integer minor currency units (7500 UYU means UYU 75.00).",
          },
          currency: { type: "string", pattern: "^[A-Z]{3}$" },
          availability: {
            type: "string",
            enum: ["available"],
            description:
              "Current inventory status; not a transactional booking guarantee.",
          },
        },
      },
    },
  },
};
