import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { createMigratedDb, insertUser } from "./helpers";

let db: PGlite;
let userId: string;
let otherUserId: string;

const RECEIPT_ONE = "11111111-1111-4111-8111-111111111111";
const RECEIPT_TWO = "22222222-2222-4222-8222-222222222222";
const WRONG_LEASE = "33333333-3333-4333-8333-333333333333";

async function createReceipt(
  id: string,
  lineMessageId: string,
  ownerId = userId,
) {
  await db.query(
    `insert into public.receipts (
      id, user_id, storage_path, mime_type, file_size_bytes,
      extraction_status, line_message_id
    ) values ($1, $2, $3, 'image/jpeg', 1024, 'pending', $4)`,
    [id, ownerId, `${ownerId}/${id}.jpg`, lineMessageId],
  );
}

async function enqueue(receiptId: string, ownerId = userId) {
  const { rows } = await db.query<{ job_id: string }>(
    `select public.enqueue_receipt_job($1::uuid, $2::uuid) as job_id`,
    [receiptId, ownerId],
  );
  return rows[0].job_id;
}

async function claim() {
  const { rows } = await db.query<{
    id: string;
    receipt_id: string;
    user_id: string;
    status: string;
    attempts: number;
    lease_token: string;
    locked_until: string;
  }>(`select * from public.claim_receipt_job()`);
  return rows[0] ?? null;
}

async function createProposal(lineMessageId: string) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.transaction_proposals (
      user_id, type, amount, description, transaction_date,
      source, status, line_message_id, expires_at
    ) values (
      $1, 'expense', 85, 'Coffee', '2026-12-31',
      'receipt', 'pending_confirmation', $2, now() + interval '30 minutes'
    ) returning id`,
    [userId, lineMessageId],
  );
  return rows[0].id;
}

beforeAll(async () => {
  db = await createMigratedDb();
  userId = await insertUser(db, "U-receipt-jobs");
  otherUserId = await insertUser(db, "U-receipt-jobs-other");
});

beforeEach(async () => {
  await db.query("delete from public.receipt_jobs");
  await db.query("delete from public.receipts");
  await db.query(
    "delete from public.transaction_proposals where user_id = $1",
    [userId],
  );
});

afterAll(async () => {
  if (db) await db.close();
});

describe("receipt job queue", () => {
  it("creates one job when the same receipt is enqueued repeatedly", async () => {
    await createReceipt(RECEIPT_ONE, "line-image-1");

    const first = await enqueue(RECEIPT_ONE);
    const second = await enqueue(RECEIPT_ONE);

    expect(first).toBe(second);

    const { rows } = await db.query<{ count: number }>(
      `select count(*)::int as count from public.receipt_jobs where receipt_id = $1`,
      [RECEIPT_ONE],
    );
    expect(rows[0].count).toBe(1);
  });

  it("rejects enqueue when the receipt belongs to another user", async () => {
    await createReceipt(RECEIPT_ONE, "line-image-2");

    await expect(enqueue(RECEIPT_ONE, otherUserId)).rejects.toThrow(
      "Receipt not found",
    );
  });

  it("rejects duplicate LINE message IDs for the same user", async () => {
    await createReceipt(RECEIPT_ONE, "same-line-message");

    await expect(
      createReceipt(RECEIPT_TWO, "same-line-message"),
    ).rejects.toThrow();
  });

  it("claims different receipts for concurrent claim calls", async () => {
    await createReceipt(RECEIPT_ONE, "line-image-3");
    await createReceipt(RECEIPT_TWO, "line-image-4");
    await enqueue(RECEIPT_ONE);
    await enqueue(RECEIPT_TWO);

    const claims = await Promise.all([claim(), claim()]);

    expect(claims.every(Boolean)).toBe(true);
    expect(new Set(claims.map((item) => item!.receipt_id)).size).toBe(2);
    expect(claims.every((item) => item!.lease_token)).toBe(true);
  });

  it("reclaims an expired lease with a new token", async () => {
    await createReceipt(RECEIPT_ONE, "line-image-5");
    await enqueue(RECEIPT_ONE);

    const first = await claim();
    expect(first).not.toBeNull();

    await db.query(
      `update public.receipt_jobs
          set locked_until = now() - interval '1 minute'
        where id = $1`,
      [first!.id],
    );

    const recovered = await claim();
    expect(recovered).not.toBeNull();
    expect(recovered!.id).toBe(first!.id);
    expect(recovered!.attempts).toBe(2);
    expect(recovered!.lease_token).not.toBe(first!.lease_token);
  });

  it("rejects a stale lease when completing a receipt job", async () => {
    await createReceipt(RECEIPT_ONE, "line-image-6");
    await enqueue(RECEIPT_ONE);
    const job = await claim();
    const proposalId = await createProposal("line-image-6");

    const { rows } = await db.query<{ completed: boolean }>(
      `select public.complete_receipt_job($1, $2, $3) as completed`,
      [job!.id, WRONG_LEASE, proposalId],
    );

    expect(rows[0].completed).toBe(false);

    const receipt = await db.query<{ extraction_status: string }>(
      `select extraction_status from public.receipts where id = $1`,
      [RECEIPT_ONE],
    );
    expect(receipt.rows[0].extraction_status).toBe("processing");
  });

  it("completes the job and links the pending proposal atomically", async () => {
    await createReceipt(RECEIPT_ONE, "line-image-7");
    await enqueue(RECEIPT_ONE);
    const job = await claim();
    const proposalId = await createProposal("line-image-7");

    const { rows } = await db.query<{ completed: boolean }>(
      `select public.complete_receipt_job($1, $2, $3) as completed`,
      [job!.id, job!.lease_token, proposalId],
    );
    expect(rows[0].completed).toBe(true);

    const receipt = await db.query<{
      extraction_status: string;
      proposal_id: string;
    }>(
      `select extraction_status, proposal_id from public.receipts where id = $1`,
      [RECEIPT_ONE],
    );
    expect(receipt.rows[0]).toEqual({
      extraction_status: "succeeded",
      proposal_id: proposalId,
    });

    const storedJob = await db.query<{
      status: string;
      lease_token: string | null;
      locked_until: string | null;
    }>(
      `select status, lease_token, locked_until from public.receipt_jobs where id = $1`,
      [job!.id],
    );
    expect(storedJob.rows[0]).toEqual({
      status: "completed",
      lease_token: null,
      locked_until: null,
    });
  });

  it("retries failures and marks the receipt failed after the final attempt", async () => {
    await createReceipt(RECEIPT_ONE, "line-image-8");
    await enqueue(RECEIPT_ONE);

    for (let attempt = 1; attempt <= 3; attempt++) {
      const job = await claim();
      expect(job).not.toBeNull();
      expect(job!.attempts).toBe(attempt);

      const { rows } = await db.query<{ failed: boolean }>(
        `select public.fail_receipt_job($1, $2, 'VISION_FAILED', 0) as failed`,
        [job!.id, job!.lease_token],
      );
      expect(rows[0].failed).toBe(true);

      if (attempt < 3) {
        const receiptState = await db.query<{
          extraction_status: string;
        }>(
          `select extraction_status from public.receipts where id = $1`,
          [RECEIPT_ONE],
        );
        expect(receiptState.rows[0].extraction_status).toBe("pending");

        await db.query(
          `update public.receipt_jobs set available_at = now() where id = $1`,
          [job!.id],
        );
      }
    }

    const jobState = await db.query<{ status: string; attempts: number }>(
      `select status, attempts from public.receipt_jobs where receipt_id = $1`,
      [RECEIPT_ONE],
    );
    expect(jobState.rows[0]).toEqual({ status: "failed", attempts: 3 });

    const receiptState = await db.query<{ extraction_status: string }>(
      `select extraction_status from public.receipts where id = $1`,
      [RECEIPT_ONE],
    );
    expect(receiptState.rows[0].extraction_status).toBe("failed");
  });

  it("rolls back receipt status when proposal completion fails", async () => {
    await createReceipt(RECEIPT_ONE, "line-image-9");
    await enqueue(RECEIPT_ONE);
    const job = await claim();
    const proposalId = await createProposal("different-message-id");

    await expect(
      db.query(
        `select public.complete_receipt_job($1, $2, $3)`,
        [job!.id, job!.lease_token, proposalId],
      ),
    ).rejects.toThrow("Receipt proposal is not eligible");

    const receipt = await db.query<{ extraction_status: string; proposal_id: string | null }>(
      `select extraction_status, proposal_id from public.receipts where id = $1`,
      [RECEIPT_ONE],
    );
    expect(receipt.rows[0]).toEqual({
      extraction_status: "processing",
      proposal_id: null,
    });

    const storedJob = await db.query<{ status: string; lease_token: string }>(
      `select status, lease_token from public.receipt_jobs where id = $1`,
      [job!.id],
    );
    expect(storedJob.rows[0].status).toBe("processing");
    expect(storedJob.rows[0].lease_token).toBe(job!.lease_token);
  });
});
