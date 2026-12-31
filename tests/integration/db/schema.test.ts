
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  categoryId,
  confirm,
  count,
  createMigratedDb,
  insertProposal,
  insertUser,
  migrationFiles,
} from "./helpers";

let db: PGlite;

beforeAll(async () => {
  db = await createMigratedDb();
});

afterAll(async () => {
  if (db) {
    await db.close();
  }
});

describe("schema", () => {
  it("creates all fourteen tables with row level security enabled", async () => {
    const { rows } = await db.query<{
      relname: string;
      relrowsecurity: boolean;
    }>(
      `select c.relname, c.relrowsecurity
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relkind = 'r'
       order by c.relname`,
    );

    expect(rows.map((r) => r.relname)).toEqual([
      "ai_gemini_usage_events",
      "ai_insights",
      "ai_jobs",
      "ai_usage_daily",
      "ai_usage_global_daily",
      "auth_rate_limits",
      "categories",
      "line_deliveries",
      "receipt_ingestion_jobs",
      "receipt_jobs",
      "receipts",
      "transaction_proposals",
      "transactions",
      "user_sessions",
      "users",
      "webhook_events",
    ]);

    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it("stores money as exact NUMERIC(14,2)", async () => {
    const { rows } = await db.query<{
      table_name: string;
      data_type: string;
      numeric_precision: number;
      numeric_scale: number;
    }>(
      `select table_name, data_type, numeric_precision, numeric_scale
       from information_schema.columns
       where table_schema = 'public'
         and column_name = 'amount'
       order by table_name`,
    );

    expect(rows).toHaveLength(2);

    for (const r of rows) {
      expect(r.data_type).toBe("numeric");
      expect(r.numeric_precision).toBe(14);
      expect(r.numeric_scale).toBe(2);
    }
  });

  it("adds decimals exactly (0.10 + 0.20 = 0.30)", async () => {
    const { rows } = await db.query<{ total: string }>(
      "select (0.10::numeric(14,2) + 0.20::numeric(14,2))::text as total",
    );

    expect(rows[0].total).toBe("0.30");
  });

  it("is idempotent: re-running the seed migration adds no duplicates", async () => {
    const before = await count(db, "categories");

    const seed = migrationFiles().find((f) =>
      f.includes("seed_default_categories"),
    )!;

    await db.exec(
      readFileSync(
        join(process.cwd(), "supabase", "migrations", seed),
        "utf8",
      ),
    );

    expect(await count(db, "categories")).toBe(before);
  });
});

describe("default categories", () => {
  it("seeds 10 expense and 6 income global categories", async () => {
    expect(
      await count(
        db,
        "categories",
        "type = 'expense' and user_id is null",
      ),
    ).toBe(10);

    expect(
      await count(
        db,
        "categories",
        "type = 'income' and user_id is null",
      ),
    ).toBe(6);
  });

  it("rejects a duplicate global category name (case-insensitive)", async () => {
    await expect(
      db.query(
        "insert into categories (name, type) values ('food & drinks', 'expense')",
      ),
    ).rejects.toThrow();
  });

  it("allows the same name under a different type", async () => {
    const { rows } = await db.query(
      "select 1 from categories where name = 'Other'",
    );

    expect(rows).toHaveLength(2);
  });
});

describe("users", () => {
  it("rejects a duplicate line_user_id", async () => {
    await insertUser(db, "U-dup");

    await expect(
      insertUser(db, "U-dup"),
    ).rejects.toThrow();
  });

  it("defaults to Thai locale, Bangkok timezone and THB", async () => {
    const id = await insertUser(db, "U-defaults");

    const { rows } = await db.query<{
      preferred_locale: string;
      timezone: string;
      currency: string;
    }>(
      "select preferred_locale, timezone, currency from users where id = $1",
      [id],
    );

    expect(rows[0]).toEqual({
      preferred_locale: "th",
      timezone: "Asia/Bangkok",
      currency: "THB",
    });
  });
});

describe("transactions constraints", () => {
  it("rejects zero, negative and invalid-type transactions", async () => {
    const u = await insertUser(db, "U-constraints");

    const insert = (type: string, amount: string) =>
      db.query(
        `insert into transactions
          (user_id, type, amount, description, transaction_date, source)
         values ($1, $2, $3, 'x', '2026-12-14', 'chat')`,
        [u, type, amount],
      );

    await expect(insert("expense", "0")).rejects.toThrow();
    await expect(insert("expense", "-5.00")).rejects.toThrow();
    await expect(insert("transfer", "10.00")).rejects.toThrow();
    await expect(insert("expense", "10.00")).resolves.toBeDefined();
  });

  it("rejects an income category on an expense transaction", async () => {
    const u = await insertUser(db, "U-cat-type");
    const salary = await categoryId(db, "Salary", "income");

    await expect(
      db.query(
        `insert into transactions
          (user_id, type, amount, description, transaction_date, source, category_id)
         values ($1, 'expense', 50, 'x', '2026-12-14', 'chat', $2)`,
        [u, salary],
      ),
    ).rejects.toThrow(/Category type does not match/);
  });

  it("rejects another user's private category", async () => {
    const owner = await insertUser(db, "U-cat-owner");
    const other = await insertUser(db, "U-cat-other");

    const { rows } = await db.query<{ id: string }>(
      `insert into categories (user_id, name, type)
       values ($1, 'My secret', 'expense')
       returning id`,
      [owner],
    );

    await expect(
      db.query(
        `insert into transactions
          (user_id, type, amount, description, transaction_date, source, category_id)
         values ($1, 'expense', 50, 'x', '2026-12-14', 'chat', $2)`,
        [other, rows[0].id],
      ),
    ).rejects.toThrow(/another user/);
  });

  it("rejects linking another user's receipt", async () => {
    const owner = await insertUser(db, "U-rcpt-owner");
    const other = await insertUser(db, "U-rcpt-other");

    const { rows } = await db.query<{ id: string }>(
      `insert into receipts
        (user_id, storage_path, mime_type, file_size_bytes)
       values ($1, $2, 'image/jpeg', 1000)
       returning id`,
      [owner, `${owner}/r1.jpg`],
    );

    await expect(
      db.query(
        `insert into transactions
          (user_id, type, amount, description, transaction_date, source, receipt_id)
         values ($1, 'expense', 50, 'x', '2026-12-14', 'receipt', $2)`,
        [other, rows[0].id],
      ),
    ).rejects.toThrow(/another user/);
  });
});

describe("receipts constraints", () => {
  it("rejects unsafe storage paths and bad MIME types", async () => {
    const u = await insertUser(db, "U-receipt-safety");

    const insert = (path: string, mime: string) =>
      db.query(
        `insert into receipts
          (user_id, storage_path, mime_type, file_size_bytes)
         values ($1, $2, $3, 1000)`,
        [u, path, mime],
      );

    await expect(
      insert("../etc/passwd", "image/jpeg"),
    ).rejects.toThrow();

    await expect(
      insert("/absolute/path.jpg", "image/jpeg"),
    ).rejects.toThrow();

    await expect(
      insert(`${u}/a.pdf`, "application/pdf"),
    ).rejects.toThrow();

    await expect(
      insert(`${u}/ok.jpg`, "image/jpeg"),
    ).resolves.toBeDefined();
  });
});

describe("proposal lifecycle", () => {
  it("cannot be pending_confirmation without an amount", async () => {
    const u = await insertUser(db, "U-incomplete");

    await expect(
      insertProposal(db, {
        userId: u,
        amount: null,
      }),
    ).rejects.toThrow();
  });

  it("does not create a transaction before confirmation", async () => {
    const u = await insertUser(db, "U-no-early-save");

    await insertProposal(db, { userId: u });

    expect(
      await count(db, "transactions", `user_id = '${u}'`),
    ).toBe(0);
  });

  it("confirms into exactly one transaction", async () => {
    const u = await insertUser(db, "U-confirm");
    const food = await categoryId(db, "Food & Drinks", "expense");

    const p = await insertProposal(db, {
      userId: u,
      categoryId: food,
    });

    const res = await confirm(db, u, p);

    expect(res.outcome).toBe("confirmed");
    expect(res.new_transaction_id).toBeTruthy();

    const { rows } = await db.query<{
      amount: string;
      type: string;
      source: string;
      category_id: string;
    }>(
      `select amount::text, type, source, category_id
       from transactions
       where id = $1`,
      [res.new_transaction_id],
    );

    expect(rows[0]).toMatchObject({
      amount: "120.00",
      type: "expense",
      source: "chat",
      category_id: food,
    });
  });

  it("repeated confirmation never duplicates the transaction", async () => {
    const u = await insertUser(db, "U-double-confirm");
    const p = await insertProposal(db, { userId: u });

    const first = await confirm(db, u, p);
    const second = await confirm(db, u, p);
    const third = await confirm(db, u, p);

    expect(first.outcome).toBe("confirmed");
    expect(second.outcome).toBe("already_confirmed");
    expect(third.outcome).toBe("already_confirmed");

    expect(second.new_transaction_id).toBe(first.new_transaction_id);

    expect(
      await count(db, "transactions", `user_id = '${u}'`),
    ).toBe(1);
  });

  it("treats another user's proposal as not found", async () => {
    const owner = await insertUser(db, "U-prop-owner");
    const attacker = await insertUser(db, "U-prop-attacker");
    const p = await insertProposal(db, { userId: owner });

    expect(
      (await confirm(db, attacker, p)).outcome,
    ).toBe("not_found");

    expect(
      await count(db, "transactions", `user_id = '${attacker}'`),
    ).toBe(0);

    const { rows } = await db.query<{ status: string }>(
      "select status from transaction_proposals where id = $1",
      [p],
    );

    expect(rows[0].status).toBe("pending_confirmation");
  });

  it("refuses an expired proposal and marks it expired", async () => {
    const u = await insertUser(db, "U-expired");

    const p = await insertProposal(db, {
      userId: u,
      expiresInMinutes: -1,
    });

    expect(
      (await confirm(db, u, p)).outcome,
    ).toBe("expired");

    expect(
      await count(db, "transactions", `user_id = '${u}'`),
    ).toBe(0);

    const { rows } = await db.query<{ status: string }>(
      "select status from transaction_proposals where id = $1",
      [p],
    );

    expect(rows[0].status).toBe("expired");
  });

  it.each([
    "cancelled",
    "expired",
    "failed",
    "needs_clarification",
    "processing",
  ])("refuses a %s proposal", async (status) => {
    const u = await insertUser(db, `U-status-${status}`);

    const p = await insertProposal(db, {
      userId: u,
      status,
      ...(status === "needs_clarification" || status === "processing"
        ? { type: null, amount: null }
        : {}),
    });

    expect(
      (await confirm(db, u, p)).outcome,
    ).toBe("not_confirmable");

    expect(
      await count(db, "transactions", `user_id = '${u}'`),
    ).toBe(0);
  });

  it("expire_stale_proposals expires only overdue open proposals", async () => {
    const u = await insertUser(db, "U-sweeper");

    const stale = await insertProposal(db, {
      userId: u,
      expiresInMinutes: -5,
    });

    const fresh = await insertProposal(db, {
      userId: u,
      expiresInMinutes: 30,
    });

    const { rows } = await db.query<{
      expire_stale_proposals: number;
    }>("select expire_stale_proposals()");

    expect(rows[0].expire_stale_proposals).toBeGreaterThanOrEqual(1);

    const status = async (id: string) =>
      (
        await db.query<{ status: string }>(
          "select status from transaction_proposals where id = $1",
          [id],
        )
      ).rows[0].status;

    expect(await status(stale)).toBe("expired");
    expect(await status(fresh)).toBe("pending_confirmation");
  });

  it("the same LINE message cannot create two proposals for one user", async () => {
    const u = await insertUser(db, "U-msg-dedupe");

    const insert = () =>
      db.query(
        `insert into transaction_proposals
          (user_id, source, expires_at, line_message_id)
         values ($1, 'chat', now() + interval '30 minutes', 'msg-123')`,
        [u],
      );

    await insert();

    await expect(insert()).rejects.toThrow();
  });

  it("links the receipt to the transaction on confirmation", async () => {
    const u = await insertUser(db, "U-receipt-link");
    const p = await insertProposal(db, { userId: u });

    const { rows } = await db.query<{ id: string }>(
      `insert into receipts
        (user_id, proposal_id, storage_path, mime_type, file_size_bytes)
       values ($1, $2, $3, 'image/png', 2048)
       returning id`,
      [u, p, `${u}/receipt.png`],
    );

    const res = await confirm(db, u, p);

    const tx = await db.query<{ receipt_id: string }>(
      "select receipt_id from transactions where id = $1",
      [res.new_transaction_id],
    );

    const rc = await db.query<{ transaction_id: string }>(
      "select transaction_id from receipts where id = $1",
      [rows[0].id],
    );

    expect(tx.rows[0].receipt_id).toBe(rows[0].id);
    expect(rc.rows[0].transaction_id).toBe(res.new_transaction_id);
  });
});

describe("dashboard totals use confirmed transactions only", () => {
  it("ignores pending, cancelled and expired proposals", async () => {
    const u = await insertUser(db, "U-totals");

    await insertProposal(db, {
      userId: u,
      amount: "999.00",
    });

    await insertProposal(db, {
      userId: u,
      amount: "888.00",
      status: "cancelled",
    });

    await insertProposal(db, {
      userId: u,
      amount: "777.00",
      expiresInMinutes: -1,
    });

    const confirmed = await insertProposal(db, {
      userId: u,
      amount: "120.50",
    });

    await confirm(db, u, confirmed);

    const { rows } = await db.query<{ total: string }>(
      `select coalesce(sum(amount), 0)::text as total
       from transactions
       where user_id = $1 and type = 'expense'`,
      [u],
    );

    expect(rows[0].total).toBe("120.50");
  });
});

describe("webhook_events", () => {
  it("enforces unique LINE event ids for idempotency", async () => {
    const insert = () =>
      db.query(
        `insert into webhook_events
          (line_webhook_event_id, event_type)
         values ('evt-1', 'message')`,
      );

    await insert();

    await expect(insert()).rejects.toThrow();
  });
});
