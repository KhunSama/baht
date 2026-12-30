
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import {
  createMigratedDb,
  insertProposal,
  insertUser,
} from "./helpers";

let db: PGlite;
let userId: string;
let otherUserId: string;

async function enqueue(
  uid: string,
  lineUserId: string,
  messageId: string,
  message = "ซื้อกาแฟ 85 บาท",
  limit = 50,
) {
  const { rows } = await db.query<{
    result: {
      status: string;
      job_id?: string;
      retry_at?: string;
    };
  }>(
    `select public.enqueue_ai_job_with_quota(
      $1::uuid, $2::text, $3::text, $4::text, $5::integer
    ) as result`,
    [uid, lineUserId, messageId, message, limit],
  );

  return rows[0].result;
}

async function reserveGemini(
  uid: string,
  userLimit = 100,
  globalLimit = 500,
) {
  const { rows } = await db.query<{
    result: {
      allowed: boolean;
      usage_date: string;
      request_id: string | null;
    };
  }>(
    `select public.reserve_gemini_request(
      $1::uuid, $2::integer, $3::integer
    ) as result`,
    [uid, userLimit, globalLimit],
  );

  return rows[0].result;
}

async function recordTokens(
  requestId: string,
  inputTokens: number,
  outputTokens: number,
) {
  const { rows } = await db.query<{
    recorded: boolean;
  }>(
    `select public.record_gemini_token_usage(
      $1::uuid,
      $2::bigint,
      $3::bigint
    ) as recorded`,
    [requestId, inputTokens, outputTokens],
  );

  return rows[0].recorded;
}

beforeAll(async () => {
  db = await createMigratedDb();

  userId = await insertUser(db, "U-quota-owner");
  otherUserId = await insertUser(db, "U-quota-other");
});

afterAll(async () => {
  if (db) await db.close();
});

describe("AI message quotas", () => {
  it("queues a valid message and reserves one quota", async () => {
    const result = await enqueue(
      userId,
      "U-quota-owner",
      "message-1",
    );

    expect(result.status).toBe("queued");
    expect(result.job_id).toBeTruthy();

    const { rows } = await db.query<{
      messages_accepted: number;
    }>(
      `select messages_accepted
       from public.ai_usage_daily
       where user_id = $1`,
      [userId],
    );

    expect(rows[0].messages_accepted).toBe(1);
  });

  it("does not consume quota for duplicate messages", async () => {
    const result = await enqueue(
      userId,
      "U-quota-owner",
      "message-1",
    );

    expect(result.status).toBe("duplicate");

    const { rows } = await db.query<{
      messages_accepted: number;
    }>(
      `select messages_accepted
       from public.ai_usage_daily
       where user_id = $1`,
      [userId],
    );

    expect(rows[0].messages_accepted).toBe(1);
  });

  it("rejects messages after the user's quota is exhausted", async () => {
    const quotaUserId = await insertUser(
      db,
      "U-quota-limit-test",
    );

    const first = await enqueue(
      quotaUserId,
      "U-quota-limit-test",
      "message-2",
      "กินข้าว 60 บาท",
      2,
    );

    const second = await enqueue(
      quotaUserId,
      "U-quota-limit-test",
      "message-3",
      "ซื้อน้ำ 20 บาท",
      2,
    );

    const third = await enqueue(
      quotaUserId,
      "U-quota-limit-test",
      "message-4",
      "ซื้อขนม 30 บาท",
      2,
    );

    expect(first.status).toBe("queued");
    expect(second.status).toBe("queued");
    expect(third.status).toBe("quota_exceeded");
    expect(third.retry_at).toBeTruthy();

    const { rows } = await db.query<{
      messages_accepted: number;
    }>(
      `select messages_accepted
       from public.ai_usage_daily
       where user_id = $1`,
      [quotaUserId],
    );

    expect(rows[0].messages_accepted).toBe(2);
  });

  it("rejects a LINE ID that does not belong to the user", async () => {
    await expect(
      enqueue(userId, "U-quota-other", "message-5"),
    ).rejects.toThrow("Unauthorized AI job user");
  });

  it("attaches edit_proposal_id and clears editing_proposal_id when queuing an edit", async () => {
    const editUserId = await insertUser(
      db,
      "U-quota-edit",
    );

    const proposalId = await insertProposal(db, {
      userId: editUserId,
    });

    await db.query(
      `update public.users
       set editing_proposal_id = $1
       where id = $2`,
      [proposalId, editUserId],
    );

    const queued = await enqueue(
      editUserId,
      "U-quota-edit",
      "edit-msg-1",
      "เนื้อหมู 95 บาท",
    );

    expect(queued.status).toBe("queued");

    const jobRow = await db.query<{
      edit_proposal_id: string | null;
    }>(
      `select edit_proposal_id
       from public.ai_jobs
       where id = $1`,
      [queued.job_id],
    );

    expect(jobRow.rows[0].edit_proposal_id).toBe(proposalId);

    const userRow = await db.query<{
      editing_proposal_id: string | null;
    }>(
      `select editing_proposal_id
       from public.users
       where id = $1`,
      [editUserId],
    );

    expect(userRow.rows[0].editing_proposal_id).toBeNull();
  });
});

describe("Gemini request quotas and usage ledger", () => {
  it("allows requests within the user's quota and returns unique request IDs", async () => {
    const first = await reserveGemini(otherUserId, 2, 500);
    const second = await reserveGemini(otherUserId, 2, 500);

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);

    expect(first.request_id).toBeTruthy();
    expect(second.request_id).toBeTruthy();
    expect(first.request_id).not.toBe(second.request_id);

    expect(first.usage_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(second.usage_date).toBe(first.usage_date);
  });

  it("rejects requests after the user's quota is exhausted", async () => {
    const third = await reserveGemini(otherUserId, 2, 500);

    expect(third.allowed).toBe(false);
    expect(third.request_id).toBeNull();
    expect(third.usage_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const { rows } = await db.query<{
      gemini_requests: number;
    }>(
      `select gemini_requests
       from public.ai_usage_daily
       where user_id = $1
         and usage_date = $2::date`,
      [otherUserId, third.usage_date],
    );

    expect(rows[0].gemini_requests).toBe(2);
  });

  it("enforces the global Gemini request quota", async () => {
    const anotherUserId = await insertUser(
      db,
      "U-quota-global",
    );

    const result = await reserveGemini(
      anotherUserId,
      100,
      1,
    );

    expect(result.allowed).toBe(false);
    expect(result.request_id).toBeNull();
  });

  it("rejects inactive users", async () => {
    const inactiveUserId = await insertUser(
      db,
      "U-quota-inactive",
    );

    await db.query(
      `update public.users
       set is_active = false
       where id = $1`,
      [inactiveUserId],
    );

    await expect(
      reserveGemini(inactiveUserId, 100, 500),
    ).rejects.toThrow("Unauthorized Gemini user");
  });

  it("records actual token usage against the reservation date", async () => {
    const reservation = await reserveGemini(
      otherUserId,
      100,
      500,
    );

    expect(reservation.allowed).toBe(true);
    expect(reservation.request_id).toBeTruthy();

    const recorded = await recordTokens(
      reservation.request_id!,
      120,
      80,
    );

    expect(recorded).toBe(true);

    const { rows } = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_daily
       where user_id = $1
         and usage_date = $2::date`,
      [otherUserId, reservation.usage_date],
    );

    expect(Number(rows[0].input_tokens)).toBe(120);
    expect(Number(rows[0].output_tokens)).toBe(80);
  });

  it("attributes tokens to the original reservation date", async () => {
    const midnightUserId = await insertUser(
      db,
      "U-quota-midnight",
    );

    const reservation = await reserveGemini(
      midnightUserId,
      10,
      500,
    );

    expect(reservation.allowed).toBe(true);

    const recorded = await recordTokens(
      reservation.request_id!,
      250,
      40,
    );

    expect(recorded).toBe(true);

    const { rows } = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_daily
       where user_id = $1
         and usage_date = $2::date`,
      [midnightUserId, reservation.usage_date],
    );

    expect(Number(rows[0].input_tokens)).toBe(250);
    expect(Number(rows[0].output_tokens)).toBe(40);
  });

  it("returns false for an unknown request ID", async () => {
    const unknownRequestId =
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

    const recorded = await recordTokens(
      unknownRequestId,
      100,
      50,
    );

    expect(recorded).toBe(false);
  });

  it("does not double-count repeated accounting", async () => {
    const accountingUserId = await insertUser(
      db,
      "U-quota-idempotent",
    );

    const reservation = await reserveGemini(
      accountingUserId,
      10,
      500,
    );

    const first = await recordTokens(
      reservation.request_id!,
      100,
      50,
    );

    const second = await recordTokens(
      reservation.request_id!,
      100,
      50,
    );

    expect(first).toBe(true);
    expect(second).toBe(true);

    const { rows } = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_daily
       where user_id = $1
         and usage_date = $2::date`,
      [accountingUserId, reservation.usage_date],
    );

    expect(Number(rows[0].input_tokens)).toBe(100);
    expect(Number(rows[0].output_tokens)).toBe(50);
  });

  it("rejects conflicting accounting retries", async () => {
    const conflictUserId = await insertUser(
      db,
      "U-quota-conflict",
    );

    const reservation = await reserveGemini(
      conflictUserId,
      10,
      500,
    );

    await recordTokens(
      reservation.request_id!,
      100,
      50,
    );

    await expect(
      recordTokens(
        reservation.request_id!,
        200,
        80,
      ),
    ).rejects.toThrow("Conflicting Gemini accounting retry");
  });

  it("enforces user quota under concurrent reservations", async () => {
    const raceUserId = await insertUser(
      db,
      "U-quota-race",
    );

    const results = await Promise.all(
      Array.from(
        { length: 6 },
        () => reserveGemini(raceUserId, 3, 500),
      ),
    );

    const allowedCount = results.filter(
      (result) => result.allowed,
    ).length;

    expect(allowedCount).toBe(3);

    const successfulIds = results
      .filter((result) => result.allowed)
      .map((result) => result.request_id);

    expect(new Set(successfulIds).size).toBe(3);
  });
});
