
import "server-only";

import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const uuid = z.string().uuid();

const stageResult = z.record(z.string(), z.unknown());

const jobSchema = z.object({
  id: uuid,
  user_id: uuid,
  line_user_id: z.string(),
  line_message_id: z.string(),
  message_text: z.string(),
  status: z.enum([
    "pending",
    "processing",
    "completed",
    "failed",
  ]),
  attempts: z.number().int(),
  max_attempts: z.number().int(),
  lease_token: uuid.nullable(),
  locked_until: z.string().nullable(),
  proposal_id: uuid.nullable(),
  edit_proposal_id: uuid.nullable(),
  created_at: z.string(),

  extraction_result: stageResult.nullable(),
  extraction_request_id: uuid.nullable(),
  extraction_input_tokens: z.number().int().nullable(),
  extraction_output_tokens: z.number().int().nullable(),
  extraction_accounted: z.boolean(),

  categorization_result: stageResult.nullable(),
  categorization_request_id: uuid.nullable(),
  categorization_input_tokens: z.number().int().nullable(),
  categorization_output_tokens: z.number().int().nullable(),
  categorization_accounted: z.boolean(),
});

export type AiJob = z.infer<typeof jobSchema>;

const enqueueSchema = z.object({
  userId: uuid,
  lineUserId: z.string().min(1),
  lineMessageId: z.string().min(1),
  messageText: z.string().trim().min(1).max(1000),
});

const enqueueResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("queued"),
    job_id: uuid,
  }),
  z.object({
    status: z.literal("duplicate"),
  }),
  z.object({
    status: z.literal("quota_exceeded"),
    retry_at: z.string().datetime({ offset: true }),
  }),
]);

export type EnqueueResult =
  | { status: "queued" }
  | { status: "duplicate" }
  | {
      status: "quota_exceeded";
      retryAt: string;
    };

export type AiStage = "extraction" | "categorization";

/**
 * Queue one LINE message while atomically reserving
 * the user's daily message quota.
 */
export async function enqueueAiJob(
  input: z.input<typeof enqueueSchema>,
): Promise<EnqueueResult> {
  const data = enqueueSchema.parse(input);

  const { data: result, error } = await getSupabaseAdmin().rpc(
    "enqueue_ai_job_with_quota",
    {
      p_user_id: data.userId,
      p_line_user_id: data.lineUserId,
      p_line_message_id: data.lineMessageId,
      p_message_text: data.messageText,
      p_message_limit: 50,
    },
  );

  if (error) {
    console.error("enqueueAiJob failed", error.code);
    throw new Error("Could not queue AI job.");
  }

  const parsed = enqueueResultSchema.parse(result);

  if (parsed.status === "quota_exceeded") {
    return {
      status: "quota_exceeded",
      retryAt: parsed.retry_at,
    };
  }

  return {
    status: parsed.status,
  };
}

/**
 * Atomically claim the next available job.
 */
export async function claimAiJob(): Promise<AiJob | null> {
  const { data, error } = await getSupabaseAdmin().rpc(
    "claim_ai_job",
  );

  if (error) {
    console.error("claimAiJob failed", error.code);
    throw new Error("Could not claim AI job.");
  }

  const row = Array.isArray(data) ? data[0] : data;

  return row ? jobSchema.parse(row) : null;
}

/**
 * Persist a completed AI stage while the worker
 * still owns the active lease.
 *
 * Existing stage results cannot be overwritten.
 */
export async function saveAiJobStage(
  jobId: string,
  leaseToken: string,
  stage: AiStage,
  result: Record<string, unknown>,
  requestId: string,
  inputTokens: number,
  outputTokens: number,
): Promise<boolean> {
  uuid.parse(jobId);
  uuid.parse(leaseToken);
  uuid.parse(requestId);
  stageResult.parse(result);

  z.number().int().nonnegative().max(10_000_000).parse(inputTokens);
  z.number().int().nonnegative().max(10_000_000).parse(outputTokens);

  const { data, error } = await getSupabaseAdmin().rpc(
    "save_ai_job_stage",
    {
      p_job_id: jobId,
      p_lease_token: leaseToken,
      p_stage: stage,
      p_result: result,
      p_request_id: requestId,
      p_input_tokens: inputTokens,
      p_output_tokens: outputTokens,
    },
  );

  if (error) {
    console.error("saveAiJobStage failed", error.code);
    throw new Error("Could not persist AI processing stage.");
  }

  return z.boolean().parse(data);
}

/**
 * Mark a persisted stage as accounted.
 *
 * Call only after record_gemini_token_usage succeeds.
 */
export async function markAiJobStageAccounted(
  jobId: string,
  leaseToken: string,
  stage: AiStage,
  requestId: string,
): Promise<boolean> {
  uuid.parse(jobId);
  uuid.parse(leaseToken);
  uuid.parse(requestId);

  const { data, error } = await getSupabaseAdmin().rpc(
    "mark_ai_job_stage_accounted",
    {
      p_job_id: jobId,
      p_lease_token: leaseToken,
      p_stage: stage,
      p_request_id: requestId,
    },
  );

  if (error) {
    console.error("markAiJobStageAccounted failed", error.code);
    throw new Error("Could not mark AI stage as accounted.");
  }

  return z.boolean().parse(data);
}

/**
 * Complete a job, provided its lease is still valid.
 */
export async function completeAiJob(
  jobId: string,
  leaseToken: string,
  proposalId: string | null,
): Promise<boolean> {
  uuid.parse(jobId);
  uuid.parse(leaseToken);

  if (proposalId !== null) {
    uuid.parse(proposalId);
  }

  const { data, error } = await getSupabaseAdmin().rpc(
    "complete_ai_job",
    {
      p_job_id: jobId,
      p_lease_token: leaseToken,
      p_proposal_id: proposalId,
    },
  );

  if (error) {
    console.error("completeAiJob failed", error.code);
    throw new Error("Could not complete AI job.");
  }

  return z.boolean().parse(data);
}

/**
 * Retry or permanently fail a job.
 */
export async function failAiJob(
  jobId: string,
  leaseToken: string,
  errorCode: string,
  retryDelaySeconds = 60,
): Promise<boolean> {
  uuid.parse(jobId);
  uuid.parse(leaseToken);

  z.string()
    .regex(/^[A-Z0-9_]{1,40}$/)
    .parse(errorCode);

  z.number()
    .int()
    .min(0)
    .max(3600)
    .parse(retryDelaySeconds);

  const { data, error } = await getSupabaseAdmin().rpc(
    "fail_ai_job",
    {
      p_job_id: jobId,
      p_lease_token: leaseToken,
      p_error_code: errorCode,
      p_retry_delay_seconds: retryDelaySeconds,
    },
  );

  if (error) {
    console.error("failAiJob failed", error.code);
    throw new Error("Could not update AI job failure.");
  }

  return z.boolean().parse(data);
}

/**
 * Atomically complete a job and enqueue its notification.
 */
export async function finalizeAiProposal(
  jobId: string,
  leaseToken: string,
  proposalId: string,
): Promise<boolean> {
  uuid.parse(jobId);
  uuid.parse(leaseToken);
  uuid.parse(proposalId);

  const { data, error } = await getSupabaseAdmin().rpc(
    "finalize_ai_proposal",
    {
      p_job_id: jobId,
      p_lease_token: leaseToken,
      p_proposal_id: proposalId,
    },
  );

  if (error) {
    console.error("finalizeAiProposal failed", error.code);
    throw new Error("Could not finalize AI proposal.");
  }

  return z.boolean().parse(data);
}

/**
 * Defer an AI job until the next Bangkok quota reset.
 */
export async function deferAiJob(
  jobId: string,
  leaseToken: string,
): Promise<boolean> {
  uuid.parse(jobId);
  uuid.parse(leaseToken);

  const { data, error } = await getSupabaseAdmin().rpc(
    "defer_ai_job",
    {
      p_job_id: jobId,
      p_lease_token: leaseToken,
    },
  );

  if (error) {
    console.error("deferAiJob failed", error.code);
    throw new Error("Could not defer AI job.");
  }

  return z.boolean().parse(data);
}
