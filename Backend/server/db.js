import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const suppliedUrl = process.env.DATABASE_URL;
if (!suppliedUrl) throw new Error("DATABASE_URL is required");
const dbUrl = new URL(suppliedUrl);
const sslMode = (dbUrl.searchParams.get("sslmode") ?? "").toLowerCase();
const poolOptions = {
  connectionString: suppliedUrl,
  max: 5,
  connectionTimeoutMillis: 8000,
  idleTimeoutMillis: 30000,
  statement_timeout: 15000,
  application_name: "pop-ai-api"
};
if (sslMode === "require") {
  // Aiven documents sslmode=require as encrypted TLS without CA verification.
  // Remove the query option so pg-connection-string cannot reinterpret it as verify-full.
  dbUrl.searchParams.delete("sslmode");
  poolOptions.connectionString = dbUrl.toString();
  poolOptions.ssl = { rejectUnauthorized: false, minVersion: "TLSv1.2" };
}

export const pool = new Pool(poolOptions);

export async function query(text, values = []) {
  return pool.query(text, values);
}

const MIGRATIONS = [
  { version: "001_pop_mobile_api", file: "./migrations/001_pop_mobile_api.sql" },
  { version: "002_classroom", file: "./migrations/002_classroom.sql" },
  { version: "003_timetable", file: "./migrations/003_timetable.sql" },
  { version: "004_timetable_1930", file: "./migrations/004_timetable_1930.sql" },
  { version: "005_survey_phases", file: "./migrations/005_survey_phases.sql" },
  { version: "006_one_submission_per_phase", file: "./migrations/006_one_submission_per_phase.sql" },
  { version: "007_app_update_notifications", file: "./migrations/007_app_update_notifications.sql" },
  { version: "008_app_usage", file: "./migrations/008_app_usage.sql" },
  { version: "009_admin_audit_log", file: "./migrations/009_admin_audit_log.sql" },
  { version: "010_app_update_files", file: "./migrations/010_app_update_files.sql" },
  { version: "011_last_seen", file: "./migrations/011_last_seen.sql" },
  { version: "012_parent_links", file: "./migrations/012_parent_links.sql" },
  { version: "013_phone_otp", file: "./migrations/013_phone_otp.sql" },
  { version: "014_phone_link_account", file: "./migrations/014_phone_link_account.sql" }
];

export async function runMigrations() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["pop_ai_api_migrations"]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS pop_schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    for (const migration of MIGRATIONS) {
      const existing = await client.query(
        "SELECT 1 FROM pop_schema_migrations WHERE version = $1",
        [migration.version]
      );
      if (existing.rowCount > 0) continue;
      const sql = await readFile(fileURLToPath(new URL(migration.file, import.meta.url)), "utf8");
      await client.query(sql);
      await client.query("INSERT INTO pop_schema_migrations(version) VALUES ($1)", [migration.version]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
