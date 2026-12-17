import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDb, insertUser } from "./helpers";

let db: PGlite;
beforeAll(async () => {
  db = await createMigratedDb();
});
afterAll(async () => {
  await db.close();
});

describe("relationships", () => {
  it("keeps one link between users and proposals, so embeds stay clear", async () => {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from pg_constraint
        where contype = 'f'
          and ((conrelid = 'users'::regclass
                and confrelid = 'transaction_proposals'::regclass)
            or (conrelid = 'transaction_proposals'::regclass
                and confrelid = 'users'::regclass))`,
    );
    expect(rows[0].n).toBe(1);
  });
});

describe("ai_jobs", () => {
  it("removes the message text once a job fails for good", async () => {
    const userId = await insertUser(db, "Ujobs");
    await db.query(
      `insert into ai_jobs (user_id, line_message_id, line_user_id, message_text)
       values ($1, 'm1', 'Ujobs', 'private text')`,
      [userId],
    );
    for (let i = 0; i < 3; i++) {
      const { rows } = await db.query<{ id: string; lease_token: string }>(
        "select * from claim_ai_job()",
      );
      await db.query("select fail_ai_job($1, $2, 'X', 0)", [
        rows[0].id,
        rows[0].lease_token,
      ]);
    }
    const { rows } = await db.query("select status, message_text from ai_jobs");
    expect(rows[0]).toEqual({ status: "failed", message_text: "[processed]" });
  });
});
