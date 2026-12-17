import "server-only";

import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { isProposalOpen } from "@/features/transactions/proposals";

const uuid = z.string().uuid();

const jobSchema = z.object({
  id: uuid,
  user_id: uuid,
  line_user_id: z.string(),
  line_message_id: z.string(),
  message_text: z.string(),
  status: z.enum(["pending", "processing", "completed", "failed"]),
  attempts: z.number().int(),
  max_attempts: z.number().int(),
  lease_token: uuid.nullable(),
  locked_until: z.string().nullable(),
  proposal_id: uuid.nullable(),
  edit_proposal_id: uuid.nullable(),
  created_at: z.string(),
});

export type AiJob = z.infer<typeof jobSchema>;

const enqueueSchema = z.object({
  userId: uuid,
  lineUserId: z.string().min(1),
  lineMessageId: z.string().min(1),
  messageText: z.string().trim().min(1).max(1000),
});

/**
 * Queue one message for AI processing.
 * Must only be called after LINE signature and user authorization.
 */
export async function enqueueAiJob(
  input: z.input<typeof enqueueSchema>,
): Promise<void> {
  const data = enqueueSchema.parse(input);

  const supabase = getSupabaseAdmin();

  // Did the user tap Edit just before sending this message?
  const { data: user, error: userError } = await supabase
    .from("users")
    .select("editing_proposal_id")
    .eq("id", data.userId)
    .single();
  if (userError) throw new Error("Could not queue AI job.");

  const editing = uuid.nullable().parse(user.editing_proposal_id);
  const editProposalId =
    editing && (await isProposalOpen(data.userId, editing)) ? editing : null;

  const { error } = await supabase.from("ai_jobs").upsert(
    {
      user_id: data.userId,
      line_user_id: data.lineUserId,
      line_message_id: data.lineMessageId,
      message_text: data.messageText,
      status: "pending",
      edit_proposal_id: editProposalId,
    },
    {
      onConflict: "user_id,line_message_id",
      ignoreDuplicates: true,
    },
  );

  if (error) {
    console.error("enqueueAiJob failed", error.code);
    throw new Error("Could not queue AI job.");
  }

  // The edit request is used up by this message.
  if (editing) {
    await supabase
      .from("users")
      .update({ editing_proposal_id: null })
      .eq("id", data.userId);
  }
}

/**
 * Atomically claim the next available job.
 */
export async function claimAiJob(): Promise<AiJob | null> {
  const { data, error } = await getSupabaseAdmin().rpc("claim_ai_job");

  if (error) {
    console.error("claimAiJob failed", error.code);
    throw new Error("Could not claim AI job.");
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row ? jobSchema.parse(row) : null;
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
  if (proposalId !== null) uuid.parse(proposalId);

  const { data, error } = await getSupabaseAdmin().rpc("complete_ai_job", {
    p_job_id: jobId,
    p_lease_token: leaseToken,
    p_proposal_id: proposalId,
  });

  if (error) {
    console.error("completeAiJob failed", error.code);
    throw new Error("Could not complete AI job.");
  }

  return z.boolean().parse(data);
}

/**
 * Retry or permanently fail a job.
 * Never store raw Gemini errors or financial text in error_code.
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
  z.number().int().min(0).max(3600).parse(retryDelaySeconds);

  const { data, error } = await getSupabaseAdmin().rpc("fail_ai_job", {
    p_job_id: jobId,
    p_lease_token: leaseToken,
    p_error_code: errorCode,
    p_retry_delay_seconds: retryDelaySeconds,
  });

  if (error) {
    console.error("failAiJob failed", error.code);
    throw new Error("Could not update AI job failure.");
  }

  return z.boolean().parse(data);
}

/** Commit job completion and notification intent in one database transaction. */
export async function finalizeAiProposal(
  jobId: string,
  leaseToken: string,
  proposalId: string,
): Promise<boolean> {
  uuid.parse(jobId);
  uuid.parse(leaseToken);
  uuid.parse(proposalId);
  const { data, error } = await getSupabaseAdmin().rpc("finalize_ai_proposal", {
    p_job_id: jobId,
    p_lease_token: leaseToken,
    p_proposal_id: proposalId,
  });
  if (error) throw new Error(`finalizeAiProposal failed: ${error.code}`);
  return z.boolean().parse(data);
}
