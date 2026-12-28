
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
    result: { allowed: boolean; usage_date: string };
  }>(
    `select public.reserve_gemini_request(
      $1::uuid, $2::integer, $3::integer
    ) as result`,
    [uid, userLimit, globalLimit],
  );

  return rows[0].result;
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
      "ซื้อกาแฟ 85 บาท",
      50,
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
      "ซื้อกาแฟ 85 บาท",
      50,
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
    // Use a fresh user so previous tests cannot affect
    // this test's daily quota.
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
      enqueue(
        userId,
        "U-quota-other",
        "message-5",
      ),
    ).rejects.toThrow("Unauthorized AI job user");
  });

  it("attaches edit_proposal_id and clears editing_proposal_id when queuing an edit", async () => {
    const editUserId = await insertUser(db, "U-quota-edit");
    const proposalId = await insertProposal(db, { userId: editUserId });

    await db.query(
      "update public.users set editing_proposal_id = $1 where id = $2",
      [proposalId, editUserId],
    );

    const queued = await enqueue(
      editUserId,
      "U-quota-edit",
      "edit-msg-1",
      "แก้เป็น 95 บาท",
      50,
    );

    expect(queued.status).toBe("queued");

    const jobRow = await db.query<{ edit_proposal_id: string | null }>(
      "select edit_proposal_id from public.ai_jobs where id = $1",
      [queued.job_id],
    );
    expect(jobRow.rows[0].edit_proposal_id).toBe(proposalId);

    const userRow = await db.query<{ editing_proposal_id: string | null }>(
      "select editing_proposal_id from public.users where id = $1",
      [editUserId],
    );
    expect(userRow.rows[0].editing_proposal_id).toBeNull();
  });
});

describe("Gemini request quotas", () => {
  it("allows requests within the user's quota", async () => {
    expect(
      (await reserveGemini(otherUserId, 2, 500)).allowed,
    ).toBe(true);

    expect(
      (await reserveGemini(otherUserId, 2, 500)).allowed,
    ).toBe(true);
  });

  it("rejects requests after the user's quota is exhausted", async () => {
    expect(
      (await reserveGemini(otherUserId, 2, 500)).allowed,
    ).toBe(false);
  });

  it("enforces the global Gemini request quota", async () => {
    const anotherUserId = await insertUser(
      db,
      "U-quota-global",
    );

    expect(
      (await reserveGemini(anotherUserId, 100, 1)).allowed,
    ).toBe(false);
  });

  it("rejects inactive users in reserve_gemini_request", async () => {
    const inactiveUserId = await insertUser(db, "U-quota-inactive");
    await db.query(
      "update public.users set is_active = false where id = $1",
      [inactiveUserId],
    );

    await expect(
      reserveGemini(inactiveUserId, 100, 500),
    ).rejects.toThrow("Unauthorized Gemini user");
  });

  it("records actual token usage", async () => {
    const { rows } = await db.query<{ recorded: boolean }>(
      `select public.record_gemini_token_usage(
        $1::uuid, 120, 80
      ) as recorded`,
      [otherUserId],
    );

    expect(rows[0].recorded).toBe(true);

    const usage = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_daily
       where user_id = $1
         and usage_date = (
           now() at time zone 'Asia/Bangkok'
         )::date`,
      [otherUserId],
    );

    expect(Number(usage.rows[0].input_tokens)).toBe(120);
    expect(Number(usage.rows[0].output_tokens)).toBe(80);
  });

  it("attributes tokens to the reservation usage_date across midnight", async () => {
    const midnightUserId = await insertUser(db, "U-quota-midnight");
    const reservation = await reserveGemini(midnightUserId, 10, 500);
    expect(reservation.allowed).toBe(true);

    const { rows } = await db.query<{ recorded: boolean }>(
      `select public.record_gemini_token_usage(
        $1::uuid, 250, 40, $2::date
      ) as recorded`,
      [midnightUserId, reservation.usage_date],
    );

    expect(rows[0].recorded).toBe(true);

    const usage = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_daily
       where user_id = $1 and usage_date = $2::date`,
      [midnightUserId, reservation.usage_date],
    );

    expect(Number(usage.rows[0].input_tokens)).toBe(250);
    expect(Number(usage.rows[0].output_tokens)).toBe(40);
  });

  it("enforces user quota under concurrent reservations", async () => {
    const raceUserId = await insertUser(db, "U-quota-race");
    const results = await Promise.all(
      Array.from({ length: 6 }, () => reserveGemini(raceUserId, 3, 500)),
    );

    const allowedCount = results.filter((r) => r.allowed).length;
    expect(allowedCount).toBe(3);
  });
});
