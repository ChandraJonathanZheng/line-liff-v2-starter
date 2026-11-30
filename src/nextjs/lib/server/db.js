import { Pool } from "pg";

// One small pool per server instance. Use Neon's *pooled* connection string (host contains "-pooler").
let pool;

export function getDb() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Database is not configured (DATABASE_URL is missing).");
  if (!pool) {
    pool = new Pool({ connectionString, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
    pool.on("error", (error) => console.error("Postgres pool error", error));
  }
  return pool;
}

// Runs fn(client) inside BEGIN/COMMIT; any thrown error rolls everything back.
export async function transaction(fn) {
  const client = await getDb().connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
