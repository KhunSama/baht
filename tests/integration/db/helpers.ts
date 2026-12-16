import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

/**
 * Boots a throwaway in-memory PostgreSQL database
 * and applies every migration in order.
 */
export async function createMigratedDb(): Promise<PGlite> {
  const db = new PGlite();

  try {
    // PGlite does not include Supabase roles by default.
    // Create them before applying production migrations.
    await db.exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_roles WHERE rolname = 'anon'
        ) THEN
          CREATE ROLE anon NOLOGIN;
        END IF;

        IF NOT EXISTS (
          SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'
        ) THEN
          CREATE ROLE authenticated NOLOGIN;
        END IF;

        IF NOT EXISTS (
          SELECT 1 FROM pg_roles WHERE rolname = 'service_role'
        ) THEN
          CREATE ROLE service_role NOLOGIN;
        END IF;
      END
      $$;
    `);

    // Apply migrations in filename order.
    for (const file of migrationFiles()) {
      await db.exec(
        readFileSync(join(MIGRATIONS_DIR, file), "utf8"),
      );
    }

    return db;
  } catch (error) {
    // Close the temporary database if initialization fails.
    await db.close();
    throw error;
  }
}


export async function insertUser(db: PGlite, lineUserId: string) {
  const { rows } = await db.query<{ id: string }>(
    "insert into users (line_user_id) values ($1) returning id",
    [lineUserId],
  );
  return rows[0].id;
}

export async function categoryId(
  db: PGlite,
  name: string,
  type: "income" | "expense",
) {
  const { rows } = await db.query<{ id: string }>(
    "select id from categories where user_id is null and name = $1 and type = $2",
    [name, type],
  );
  return rows[0].id;
}

type ProposalInput = {
  userId: string;
  status?: string;
  expiresInMinutes?: number;
  categoryId?: string | null;
  type?: string | null;
  amount?: string | null;
};

export async function insertProposal(db: PGlite, input: ProposalInput) {
  const { rows } = await db.query<{ id: string }>(
    `insert into transaction_proposals
       (user_id, type, amount, description, category_id, transaction_date,
        source, status, expires_at)
     values ($1, $2, $3, 'ค่าข้าว', $4, '2026-12-14', 'chat', $5,
             now() + ($6 || ' minutes')::interval)
     returning id`,
    [
      input.userId,
      input.type === undefined ? "expense" : input.type,
      input.amount === undefined ? "120.00" : input.amount,
      input.categoryId ?? null,
      input.status ?? "pending_confirmation",
      String(input.expiresInMinutes ?? 30),
    ],
  );
  return rows[0].id;
}

export async function confirm(db: PGlite, userId: string, proposalId: string) {
  const { rows } = await db.query<{
    outcome: string;
    new_transaction_id: string | null;
  }>("select * from confirm_transaction_proposal($1, $2)", [
    userId,
    proposalId,
  ]);
  return rows[0];
}

export async function count(db: PGlite, table: string, where = "true") {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from ${table} where ${where}`,
  );
  return rows[0].n;
}
