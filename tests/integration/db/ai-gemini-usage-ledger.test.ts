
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
  insertUser,
} from "./helpers";

let db: PGlite;
let userId: string;

async function reserve(uid = userId) {
  const { rows } = await db.query<{
    result: {
      allowed: boolean;
      usage_date: string;
      request_id: string | null;
    };
  }>(
    `select public.reserve_gemini_request(
      $1::uuid, 100, 500
    ) as result`,
    [uid],
  );

  return rows[0].result;
}

async function recordTokens(
  requestId: string,
  input: number,
  output: number,
) {
  const { rows } = await db.query<{ recorded: boolean }>(
    `select public.record_gemini_token_usage(
      $1::uuid, $2::bigint, $3::bigint
    ) as recorded`,
    [requestId, input, output],
  );

  return rows[0].recorded;
}

beforeAll(async () => {
  db = await createMigratedDb();
  userId = await insertUser(db, "U-gemini-ledger");
});

afterAll(async () => {
  if (db) await db.close();
});

describe("Gemini usage ledger", () => {
  it("creates a unique reservation for every request", async () => {
    const first = await reserve();
    const second = await reserve();

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);

    expect(first.request_id).toBeTruthy();
    expect(second.request_id).toBeTruthy();
    expect(first.request_id).not.toBe(second.request_id);
    expect(first.usage_date).toBe(second.usage_date);
  });

  it("records token usage exactly once", async () => {
    const reservation = await reserve();
    const requestId = reservation.request_id!;

    expect(await recordTokens(requestId, 100, 50)).toBe(true);
    expect(await recordTokens(requestId, 100, 50)).toBe(true);

    const { rows } = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_daily
       where user_id = $1 and usage_date = $2::date`,
      [userId, reservation.usage_date],
    );

    expect(Number(rows[0].input_tokens)).toBe(100);
    expect(Number(rows[0].output_tokens)).toBe(50);
  });

  it("rejects conflicting accounting retries", async () => {
    const reservation = await reserve();
    const requestId = reservation.request_id!;

    await recordTokens(requestId, 100, 50);

    await expect(
      recordTokens(requestId, 200, 80),
    ).rejects.toThrow("Conflicting Gemini accounting retry");
  });

  it("returns false for an unknown request ID", async () => {
    const result = await recordTokens(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      100,
      50,
    );

    expect(result).toBe(false);
  });

  it("rejects negative token counts", async () => {
    const reservation = await reserve();

    await expect(
      recordTokens(reservation.request_id!, -1, 50),
    ).rejects.toThrow();
  });

  it("serializes simultaneous accounting attempts", async () => {
    // Use an isolated user so previous tests cannot affect totals.
    const concurrencyUserId = await insertUser(
      db,
      "U-gemini-ledger-concurrency",
    );

    const reservation = await reserve(concurrencyUserId);
    const requestId = reservation.request_id!;

    const results = await Promise.all(
      Array.from(
        { length: 5 },
        () => recordTokens(requestId, 300, 100),
      ),
    );

    expect(results.every(Boolean)).toBe(true);

    const { rows } = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_daily
       where user_id = $1 and usage_date = $2::date`,
      [concurrencyUserId, reservation.usage_date],
    );

    expect(Number(rows[0].input_tokens)).toBe(300);
    expect(Number(rows[0].output_tokens)).toBe(100);
  });

  it("preserves user and global token totals consistently", async () => {
    const reservation = await reserve();

    await recordTokens(
      reservation.request_id!,
      75,
      25,
    );

    const userUsage = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_daily
       where user_id = $1 and usage_date = $2::date`,
      [userId, reservation.usage_date],
    );

    const globalUsage = await db.query<{
      input_tokens: number;
      output_tokens: number;
    }>(
      `select input_tokens, output_tokens
       from public.ai_usage_global_daily
       where usage_date = $1::date`,
      [reservation.usage_date],
    );

    // Global totals include other users, so check that
    // they are at least as large as this user's totals.
    expect(Number(globalUsage.rows[0].input_tokens))
      .toBeGreaterThanOrEqual(Number(userUsage.rows[0].input_tokens));

    expect(Number(globalUsage.rows[0].output_tokens))
      .toBeGreaterThanOrEqual(Number(userUsage.rows[0].output_tokens));
  });

  it("rejects incomplete persisted extraction stages", async () => {
    const reservation = await reserve();

    await expect(
      db.query(
        `insert into public.ai_jobs (
          user_id,
          line_user_id,
          line_message_id,
          message_text,
          status,
          extraction_result,
          extraction_request_id,
          extraction_input_tokens,
          extraction_output_tokens
        )
        values (
          $1, 'U-gemini-ledger', 'invalid-stage',
          'coffee', 'pending', '{}'::jsonb,
          $2, null, 10
        )`,
        [userId, reservation.request_id],
      ),
    ).rejects.toThrow();
  });
});
