import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { FastifyBaseLogger } from "fastify";
import { Pool } from "pg";
import { createLogger } from "../logging.js";

export interface Database {
  orm: NodePgDatabase;
  check(): Promise<void>;
  close(): Promise<void>;
}

export function createDatabase(
  connectionString: string,
  logger: FastifyBaseLogger = createLogger(),
): Database {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 2000,
    query_timeout: 2000,
    max: 5,
  });
  // Idle connections can fail independently of an active query.
  pool.on("error", (error) =>
    logger.error(
      { event: "database.pool_failed", err: error },
      "PostgreSQL pool error",
    ),
  );
  const db = drizzle({ client: pool });
  return {
    orm: db,
    async check() {
      await db.execute(sql`select 1`);
    },
    async close() {
      await pool.end();
    },
  };
}
