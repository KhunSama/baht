import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMigratedDb, insertUser } from "./helpers";

let db: PGlite;
let userId: string;
let otherUserId: string;

const LEASE_ONE = "11111111-1111-4111-8111-111111111111";

async function enqueue(messageId: string, ownerId = userId, lineUserId = "U-ingestion") {
  const { rows } = await db.query<{ job_id: string }>(
    `select public.enqueue_receipt_ingestion_job($1::uuid, $2, $3) as job_id`,
    [ownerId, lineUserId, messageId],
  );
  return rows[0].job_id;
}

async function claim() {
  const { rows } = await db.query<{
    id: string;
    user_id: string;
    line_user_id: string;
    line_message_id: string;
    status: string;
    attempts: number;
    lease_token: string;
  }>(`select * from public.claim_receipt_ingestion_job()`);
  return rows[0] ?? null;
}

async function createReceipt(messageId: string, ownerId = userId) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.receipts (
       user_id, storage_path, mime_type, file_size_bytes, extraction_status, line_message_id
     ) values ($1, $2, 'image/jpeg', 1024, 'pending', $3)
     returning id`,
    [ownerId, `${ownerId}/${messageId}.jpg`, messageId],
  );
  return rows[0].id;
}

beforeAll(async () => {
  db = await createMigratedDb();
  userId = await insertUser(db, "U-ingestion");
  otherUserId = await insertUser(db, "U-ingestion-other");
});

beforeEach(async () => {
  await db.query("delete from public.receipt_ingestion_jobs");
  await db.query("delete from public.receipt_jobs");
  await db.query("delete from public.receipts");

  // Restore the test user after tests that deactivate it.
  await db.query(
    "update public.users set is_active = true where id = $1",
    [userId],
  );
});

afterAll(async () => {
  if (db) await db.close();
});

describe("receipt ingestion queue", () => {
  it("enqueues a LINE image message idempotently", async () => {
    const first = await enqueue("line-image-1");
    const second = await enqueue("line-image-1");
    expect(second).toBe(first);
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.receipt_ingestion_jobs where line_message_id = 'line-image-1'`,
    );
    expect(rows[0].n).toBe(1);
  });

  it("rejects a mismatched LINE identity or inactive user", async () => {
    await expect(enqueue("line-image-2", userId, "U-someone-else")).rejects.toThrow(
      "Approved user not found",
    );
    await db.query("update public.users set is_active = false where id = $1", [userId]);
    await expect(enqueue("line-image-3")).rejects.toThrow("Approved user not found");
  });

  it("rejects a user ID that does not exist", async () => {
    await expect(
      enqueue("line-image-4", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    ).rejects.toThrow("Approved user not found");
  });

  it("claims different jobs for concurrent workers", async () => {
    await enqueue("line-image-5");
    await enqueue("line-image-6");
    const claims = await Promise.all([claim(), claim()]);
    expect(claims.every(Boolean)).toBe(true);
    expect(new Set(claims.map((item) => item!.line_message_id)).size).toBe(2);
    expect(claims.every((item) => item!.lease_token)).toBe(true);
  });

  it("reclaims an expired lease with a new token", async () => {
    await enqueue("line-image-7");
    const first = await claim();
    expect(first).not.toBeNull();
    await db.query(
      `update public.receipt_ingestion_jobs set locked_until = now() - interval '1 minute' where id = $1`,
      [first!.id],
    );
    const recovered = await claim();
    expect(recovered?.id).toBe(first!.id);
    expect(recovered?.attempts).toBe(2);
    expect(recovered?.lease_token).not.toBe(first!.lease_token);
  });

  it("rejects completion from a stale lease", async () => {
    await enqueue("line-image-8");
    const job = await claim();
    const receiptId = await createReceipt("line-image-8");
    const { rows } = await db.query<{ completed: boolean }>(
      `select public.complete_receipt_ingestion_job($1, $2, $3) as completed`,
      [job!.id, LEASE_ONE, receiptId],
    );
    expect(rows[0].completed).toBe(false);
  });

  it("completes only when receipt owner and LINE message match", async () => {
    await enqueue("line-image-9");
    const job = await claim();
    const wrongReceipt = await createReceipt("different-message");
    await expect(
      db.query(
        `select public.complete_receipt_ingestion_job($1, $2, $3)`,
        [job!.id, job!.lease_token, wrongReceipt],
      ),
    ).rejects.toThrow("Stored receipt does not match ingestion job");
    const receiptId = await createReceipt("line-image-9");
    const { rows } = await db.query<{ completed: boolean }>(
      `select public.complete_receipt_ingestion_job($1, $2, $3) as completed`,
      [job!.id, job!.lease_token, receiptId],
    );
    expect(rows[0].completed).toBe(true);
  });

  it("retries failures and permanently fails after the final attempt", async () => {
    await enqueue("line-image-10");
    for (let attempt = 1; attempt <= 3; attempt++) {
      const job = await claim();
      expect(job).not.toBeNull();
      const { rows } = await db.query<{ failed: boolean }>(
        `select public.fail_receipt_ingestion_job($1, $2, 'LINE_DOWNLOAD_FAILED', 0) as failed`,
        [job!.id, job!.lease_token],
      );
      expect(rows[0].failed).toBe(true);
      const state = await db.query<{ status: string; attempts: number }>(
        `select status, attempts from public.receipt_ingestion_jobs where id = $1`,
        [job!.id],
      );
      expect(state.rows[0].status).toBe(attempt === 3 ? "failed" : "pending");
      expect(state.rows[0].attempts).toBe(attempt);
    }
    expect(await claim()).toBeNull();
  });

  it("does not allow a completed job without a receipt", async () => {
    await enqueue("line-image-11");
    const job = await claim();
    await expect(
      db.query(
        `update public.receipt_ingestion_jobs set status = 'completed' where id = $1`,
        [job!.id],
      ),
    ).rejects.toThrow();
  });

  it("enforces RLS and denies browser roles direct table access", async () => {
    const { rows } = await db.query<{
      rls: boolean;
      anon_read: boolean;
      authenticated_read: boolean;
      service_read: boolean;
    }>(
      `select c.relrowsecurity as rls,
        has_table_privilege('anon', 'public.receipt_ingestion_jobs', 'select') as anon_read,
        has_table_privilege('authenticated', 'public.receipt_ingestion_jobs', 'select') as authenticated_read,
        has_table_privilege('service_role', 'public.receipt_ingestion_jobs', 'select') as service_read
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = 'receipt_ingestion_jobs'`,
    );
    expect(rows[0]).toEqual({ rls: true, anon_read: false, authenticated_read: false, service_read: true });
  });

  it("grants queue RPC execution only to service_role", async () => {
    const { rows } = await db.query<{ name: string; anon: boolean; authenticated: boolean; service: boolean }>(
      `select p.proname as name,
        has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
        has_function_privilege('service_role', p.oid, 'execute') as service
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in (
         'enqueue_receipt_ingestion_job', 'claim_receipt_ingestion_job',
         'complete_receipt_ingestion_job', 'fail_receipt_ingestion_job'
       ) order by p.proname`,
    );
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.anon).toBe(false);
      expect(row.authenticated).toBe(false);
      expect(row.service).toBe(true);
    }
  });
});
