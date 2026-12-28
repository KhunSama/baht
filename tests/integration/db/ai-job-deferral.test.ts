
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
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

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const LEASE_TOKEN = "22222222-2222-4222-8222-222222222222";
const WRONG_TOKEN = "33333333-3333-4333-8333-333333333333";

async function createProcessingJob(
  options: {
    attempts?: number;
    leaseToken?: string;
    lockedUntil?: string;
  } = {},
) {
  const {
    attempts = 1,
    leaseToken = LEASE_TOKEN,
    lockedUntil = "now() + interval '1 minute'",
  } = options;

  const { rows } = await db.query<{
    id: string;
  }>(
    `insert into public.ai_jobs (
      id,
      user_id,
      line_user_id,
      line_message_id,
      message_text,
      status,
      attempts,
      max_attempts,
      lease_token,
      locked_until
    )
    values (
      $1,
      $2,
      'U-deferral-test',
      $3,
      'ซื้อกาแฟ 85 บาท',
      'processing',
      $4,
      3,
      $5,
      ${lockedUntil}
    )
    returning id`,
    [
      JOB_ID,
      userId,
      `message-${JOB_ID}`,
      attempts,
      leaseToken,
    ],
  );

  return rows[0].id;
}

async function deferJob(
  jobId: string,
  leaseToken: string,
): Promise<boolean> {
  const { rows } = await db.query<{
    deferred: boolean;
  }>(
    `select public.defer_ai_job(
      $1::uuid,
      $2::uuid
    ) as deferred`,
    [jobId, leaseToken],
  );

  return rows[0].deferred;
}

beforeAll(async () => {
  db = await createMigratedDb();
  userId = await insertUser(db, "U-deferral-test");
});

beforeEach(async () => {
  await db.query(
    "delete from public.ai_jobs where id = $1",
    [JOB_ID],
  );
});

afterAll(async () => {
  if (db) {
    await db.close();
  }
});

describe("AI job quota deferral", () => {
  it("defers a processing job successfully", async () => {
    await createProcessingJob();

    const result = await deferJob(JOB_ID, LEASE_TOKEN);

    expect(result).toBe(true);
  });

  it("restores the attempt count without consuming a retry", async () => {
    await createProcessingJob({ attempts: 2 });

    await deferJob(JOB_ID, LEASE_TOKEN);

    const { rows } = await db.query<{
      attempts: number;
      max_attempts: number;
    }>(
      `select attempts, max_attempts
       from public.ai_jobs
       where id = $1`,
      [JOB_ID],
    );

    expect(rows[0].attempts).toBe(1);
    expect(rows[0].max_attempts).toBe(3);
  });

  it("clears the processing lease", async () => {
    await createProcessingJob();

    await deferJob(JOB_ID, LEASE_TOKEN);

    const { rows } = await db.query<{
      status: string;
      lease_token: string | null;
      locked_until: string | null;
    }>(
      `select status, lease_token, locked_until
       from public.ai_jobs
       where id = $1`,
      [JOB_ID],
    );

    expect(rows[0].status).toBe("pending");
    expect(rows[0].lease_token).toBeNull();
    expect(rows[0].locked_until).toBeNull();
  });

  it("sets availability to the next Bangkok midnight", async () => {
    await createProcessingJob();

    await deferJob(JOB_ID, LEASE_TOKEN);

    const { rows } = await db.query<{
      available_at: string;
      expected_reset: string;
    }>(
      `select
        available_at::text as available_at,
        (
          (
            (now() at time zone 'Asia/Bangkok')::date + 1
          )::timestamp
          at time zone 'Asia/Bangkok'
        )::text as expected_reset
       from public.ai_jobs
       where id = $1`,
      [JOB_ID],
    );

    expect(
      new Date(rows[0].available_at).getTime(),
    ).toBe(
      new Date(rows[0].expected_reset).getTime(),
    );
  });

  it("rejects an incorrect lease token", async () => {
    await createProcessingJob();

    const result = await deferJob(JOB_ID, WRONG_TOKEN);

    expect(result).toBe(false);

    const { rows } = await db.query<{
      status: string;
      attempts: number;
      lease_token: string;
    }>(
      `select status, attempts, lease_token
       from public.ai_jobs
       where id = $1`,
      [JOB_ID],
    );

    expect(rows[0].status).toBe("processing");
    expect(rows[0].attempts).toBe(1);
    expect(rows[0].lease_token).toBe(LEASE_TOKEN);
  });

  it("rejects an expired lease", async () => {
    await createProcessingJob({
      lockedUntil: "now() - interval '1 minute'",
    });

    const result = await deferJob(JOB_ID, LEASE_TOKEN);

    expect(result).toBe(false);

    const { rows } = await db.query<{
      status: string;
      attempts: number;
    }>(
      `select status, attempts
       from public.ai_jobs
       where id = $1`,
      [JOB_ID],
    );

    expect(rows[0].status).toBe("processing");
    expect(rows[0].attempts).toBe(1);
  });
});
