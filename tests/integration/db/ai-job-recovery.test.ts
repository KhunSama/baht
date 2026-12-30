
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

const JOB_ONE = "11111111-1111-4111-8111-111111111111";
const JOB_TWO = "22222222-2222-4222-8222-222222222222";

const OLD_LEASE = "33333333-3333-4333-8333-333333333333";

async function createPendingJob(
  id: string,
  messageId: string,
) {
  await db.query(
    `insert into public.ai_jobs (
      id,
      user_id,
      line_user_id,
      line_message_id,
      message_text
    )
    values ($1, $2, 'U-recovery-test', $3, 'coffee 85 baht')`,
    [id, userId, messageId],
  );
}

async function createProposal(
  messageId: string,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.transaction_proposals (
      user_id,
      type,
      amount,
      description,
      category_id,
      transaction_date,
      source,
      status,
      line_message_id,
      expires_at
    )
    values (
      $1,
      'expense',
      85,
      'Coffee',
      null,
      '2026-12-30',
      'chat',
      'pending_confirmation',
      $2,
      now() + interval '30 minutes'
    )
    returning id`,
    [userId, messageId],
  );

  return rows[0].id;
}

async function claimJob() {
  const { rows } = await db.query<{
    id: string;
    lease_token: string;
    attempts: number;
  }>(
    "select id, lease_token, attempts from public.claim_ai_job()",
  );

  return rows[0] ?? null;
}

beforeAll(async () => {
  db = await createMigratedDb();
  userId = await insertUser(db, "U-recovery-test");
});

beforeEach(async () => {
  await db.query(
    "delete from public.ai_jobs where user_id = $1",
    [userId],
  );

  await db.query(
    "delete from public.transaction_proposals where user_id = $1",
    [userId],
  );
});

afterAll(async () => {
  if (db) {
    await db.close();
  }
});

describe("AI job crash recovery", () => {
  it("reclaims an expired lease with a new token", async () => {
    await createPendingJob(JOB_ONE, "recovery-message-1");

    const first = await claimJob();

    expect(first).not.toBeNull();
    expect(first!.id).toBe(JOB_ONE);
    expect(first!.attempts).toBe(1);

    await db.query(
      `update public.ai_jobs
       set locked_until = now() - interval '1 minute'
       where id = $1`,
      [JOB_ONE],
    );

    const recovered = await claimJob();

    expect(recovered).not.toBeNull();
    expect(recovered!.id).toBe(JOB_ONE);
    expect(recovered!.attempts).toBe(2);
    expect(recovered!.lease_token).not.toBe(
      first!.lease_token,
    );

    const { rows } = await db.query<{ completed: boolean }>(
      `select public.complete_ai_job(
        $1::uuid,
        $2::uuid,
        null
      ) as completed`,
      [JOB_ONE, first!.lease_token],
    );

    expect(rows[0].completed).toBe(false);
  });

  it("does not reclaim a job after maximum attempts are exhausted", async () => {
    await createPendingJob(JOB_ONE, "recovery-message-2");

    await db.query(
      `update public.ai_jobs
       set status = 'processing',
           attempts = max_attempts,
           lease_token = $2,
           locked_until = now() - interval '1 minute'
       where id = $1`,
      [JOB_ONE, OLD_LEASE],
    );

    const claimed = await claimJob();

    expect(claimed).toBeNull();

    const { rows } = await db.query<{
      status: string;
      error_code: string;
      lease_token: string | null;
    }>(
      `select status, error_code, lease_token
       from public.ai_jobs
       where id = $1`,
      [JOB_ONE],
    );

    expect(rows[0].status).toBe("failed");
    expect(rows[0].error_code).toBe("MAX_ATTEMPTS");
    expect(rows[0].lease_token).toBeNull();
  });

  it("assigns different jobs to concurrent workers", async () => {
    await createPendingJob(JOB_ONE, "recovery-message-3");
    await createPendingJob(JOB_TWO, "recovery-message-4");

    const results = await Promise.all([
      claimJob(),
      claimJob(),
    ]);

    expect(results.every(Boolean)).toBe(true);

    const claimedIds = results.map((result) => result!.id);

    expect(new Set(claimedIds).size).toBe(2);

    expect(claimedIds.sort()).toEqual(
      [JOB_ONE, JOB_TWO].sort(),
    );

    expect(
      results.every((result) => result!.lease_token),
    ).toBe(true);
  });
});

describe("AI proposal finalization", () => {
  it("rejects finalization with an expired lease", async () => {
    await createPendingJob(JOB_ONE, "recovery-message-5");

    const proposalId = await createProposal(
      "recovery-message-5",
    );

    await db.query(
      `update public.ai_jobs
       set status = 'processing',
           lease_token = $2,
           locked_until = now() - interval '1 minute'
       where id = $1`,
      [JOB_ONE, OLD_LEASE],
    );

    const { rows } = await db.query<{ finalized: boolean }>(
      `select public.finalize_ai_proposal(
        $1::uuid,
        $2::uuid,
        $3::uuid
      ) as finalized`,
      [JOB_ONE, OLD_LEASE, proposalId],
    );

    expect(rows[0].finalized).toBe(false);

    const deliveries = await db.query<{ n: number }>(
      `select count(*)::int as n
       from public.line_deliveries
       where proposal_id = $1`,
      [proposalId],
    );

    expect(deliveries.rows[0].n).toBe(0);
  });

  it("rolls back delivery insertion if job finalization fails", async () => {
    await createPendingJob(JOB_ONE, "recovery-message-6");

    const proposalId = await createProposal(
      "recovery-message-6",
    );

    await db.query(
      `update public.ai_jobs
       set status = 'processing',
           lease_token = $2,
           locked_until = now() + interval '2 minutes'
       where id = $1`,
      [JOB_ONE, OLD_LEASE],
    );

    await db.exec(`
      create function public.test_fail_ai_job_completion()
      returns trigger
      language plpgsql
      as $$
      begin
        if new.status = 'completed' then
          raise exception 'Simulated finalization failure';
        end if;

        return new;
      end;
      $$;

      create trigger test_fail_ai_job_completion
      before update on public.ai_jobs
      for each row
      execute function public.test_fail_ai_job_completion();
    `);

    try {
      await expect(
        db.query(
          `select public.finalize_ai_proposal(
            $1::uuid,
            $2::uuid,
            $3::uuid
          )`,
          [JOB_ONE, OLD_LEASE, proposalId],
        ),
      ).rejects.toThrow("Simulated finalization failure");

      const deliveries = await db.query<{ n: number }>(
        `select count(*)::int as n
         from public.line_deliveries
         where proposal_id = $1`,
        [proposalId],
      );

      expect(deliveries.rows[0].n).toBe(0);

      const jobs = await db.query<{
        status: string;
        proposal_id: string | null;
        lease_token: string | null;
      }>(
        `select status, proposal_id, lease_token
         from public.ai_jobs
         where id = $1`,
        [JOB_ONE],
      );

      expect(jobs.rows[0].status).toBe("processing");
      expect(jobs.rows[0].proposal_id).toBeNull();
      expect(jobs.rows[0].lease_token).toBe(OLD_LEASE);
    } finally {
      await db.exec(`
        drop trigger if exists test_fail_ai_job_completion
        on public.ai_jobs;

        drop function if exists
        public.test_fail_ai_job_completion();
      `);
    }
  });
});
