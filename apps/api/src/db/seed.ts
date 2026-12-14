import { readConfig } from "../config.js";
import { createDatabase } from "./client.js";
import { seedDevelopment } from "./seed-data.js";

if (process.env.NODE_ENV === "production")
  throw new Error("Development seed cannot run in production");
const database = createDatabase(readConfig().databaseUrl);
try {
  await seedDevelopment(database.orm);
  console.log("Development seed applied");
} finally {
  await database.close();
}
