// Creates or updates every table, index and trigger in the Neon database. Safe to run again.
// Usage: npm run db:setup   (reads DATABASE_URL from .env.local)
import { readFile } from "node:fs/promises";
import pg from "pg";

const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is empty. Fill it in .env.local first.");
  process.exit(1);
}

const sql = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
const client = new pg.Client({ connectionString });
await client.connect();
try {
  await client.query(sql);
  const { rows } = await client.query("select table_name from information_schema.tables where table_schema = 'public' order by table_name");
  console.log("Schema applied. Tables:", rows.map((row) => row.table_name).join(", "));
} finally {
  await client.end();
}
