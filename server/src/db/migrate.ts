import "dotenv/config";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required to run database migrations.");
}

const pool = new Pool({
  connectionString,
  max: 1,
  connectionTimeoutMillis: 5000,
});

try {
  const migrationUrl = new URL("../../migrations/001_agent_history.sql", import.meta.url);
  const migration = await readFile(migrationUrl, "utf8");
  await pool.query(migration);
  process.stdout.write("Applied agent history schema migration.\n");
} catch (error) {
  throw new Error("Agent history database migration failed.", { cause: error });
} finally {
  await pool.end();
}
