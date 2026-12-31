import "server-only";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const uuid = z.string().uuid();

const ingestionJobSchema = z.object({
  id: uuid,
  user_id: uuid,
  line_user_id: z.string().min(1),
  line_message_id: z.string().min(1),
  status: z.literal("processing"),
  attempts: z.number().int().positive(),
  max_attempts: z.number().int().positive(),
  lease_token: uuid,
  locked_until: z.string(),
});

export type ReceiptIngestionJob = z.infer<typeof ingestionJobSchema>;

export async function enqueueReceiptIngestionJob(input: {
  userId: string;
  lineUserId: string;
  lineMessageId: string;
}): Promise<string> {
  uuid.parse(input.userId);
  const lineUserId = z.string().trim().min(1).max(128).parse(input.lineUserId);
  const lineMessageId = z.string().trim().min(1).max(128).parse(input.lineMessageId);

  const { data, error } = await getSupabaseAdmin().rpc(
    "enqueue_receipt_ingestion_job",
    {
      p_user_id: input.userId,
      p_line_user_id: lineUserId,
      p_line_message_id: lineMessageId,
    },
  );
  if (error) {
    console.error("enqueueReceiptIngestionJob failed", error.code);
    throw new Error("Could not queue receipt image.");
  }
  return uuid.parse(data);
}

export async function claimReceiptIngestionJob(): Promise<ReceiptIngestionJob | null> {
  const { data, error } = await getSupabaseAdmin().rpc("claim_receipt_ingestion_job");
  if (error) {
    console.error("claimReceiptIngestionJob failed", error.code);
    throw new Error("Could not claim receipt ingestion job.");
  }
  const row = Array.isArray(data) ? data[0] : data;
  return row ? ingestionJobSchema.parse(row) : null;
}

export async function completeReceiptIngestionJob(
  jobId: string,
  leaseToken: string,
  receiptId: string,
): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin().rpc(
    "complete_receipt_ingestion_job",
    { p_job_id: uuid.parse(jobId), p_lease_token: uuid.parse(leaseToken), p_receipt_id: uuid.parse(receiptId) },
  );
  if (error) {
    console.error("completeReceiptIngestionJob failed", error.code);
    throw new Error("Could not complete receipt ingestion job.");
  }
  return z.boolean().parse(data);
}

export async function failReceiptIngestionJob(
  jobId: string,
  leaseToken: string,
  errorCode: string,
  retryDelaySeconds = 60,
): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin().rpc(
    "fail_receipt_ingestion_job",
    {
      p_job_id: uuid.parse(jobId),
      p_lease_token: uuid.parse(leaseToken),
      p_error_code: z.string().regex(/^[A-Z0-9_]{1,40}$/).parse(errorCode),
      p_retry_delay_seconds: z.number().int().min(0).max(3600).parse(retryDelaySeconds),
    },
  );
  if (error) {
    console.error("failReceiptIngestionJob failed", error.code);
    throw new Error("Could not update receipt ingestion failure.");
  }
  return z.boolean().parse(data);
}
