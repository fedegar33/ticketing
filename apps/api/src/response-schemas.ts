export const messageResponse = {
  type: "object",
  required: ["message"],
  properties: { message: { type: "string" } },
};

// Fastify errors include statusCode/error; handler validation errors only have message.
export const errorResponse = {
  type: "object",
  required: ["message"],
  properties: {
    message: { type: "string" },
    error: { type: "string" },
    statusCode: { type: "integer" },
  },
};
