import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { downloadLineImage } from "@/lib/line/client";
import { detectReceiptImage } from "./validation";
import {
  claimReceiptIngestionJob,
  completeReceiptIngestionJob,
  failReceiptIngestionJob,
  type ReceiptIngestionJob,
} from "./jobs";

export type ReceiptIngestionResult =
  | { status: "no_jobs" }
  | { status: "stored"; receiptId: string }
  | { status: "retry_scheduled" }
  | { status: "failed" }
  | { status: "lease_expired" };

async function findOrCreateReceipt(job: ReceiptIngestionJob, buffer: Buffer) {
  const supabase = getSupabaseAdmin();
  const image = detectReceiptImage(buffer);
  const storagePath = `${job.user_id}/${job.id}.${image.extension}`;

  // Stable path makes retries safe if the upload succeeded but DB finalization did not.
  const { error: uploadError } = await supabase.storage
    .from("receipts")
    .upload(storagePath, buffer, {
      contentType: image.mimeType,
      upsert: true,
      cacheControl: "0",
    });
  if (uploadError) {
    console.error("Receipt Storage upload failed", uploadError.name);
    throw new Error("RECEIPT_STORAGE_FAILED");
  }

  const { data: existing, error: lookupError } = await supabase
    .from("receipts")
    .select("id")
    .eq("user_id", job.user_id)
    .eq("line_message_id", job.line_message_id)
    .maybeSingle();
  if (lookupError) throw new Error("RECEIPT_LOOKUP_FAILED");
  if (existing) return existing.id as string;

  const { data: inserted, error: insertError } = await supabase
    .from("receipts")
    .insert({
      user_id: job.user_id,
      storage_path: storagePath,
      mime_type: image.mimeType,
      file_size_bytes: buffer.length,
      line_message_id: job.line_message_id,
      extraction_status: "pending",
    })
    .select("id")
    .single();

  if (insertError) {
    // A concurrent retry may have inserted the same LINE message first.
    if (insertError.code === "23505") {
      const { data: raced } = await supabase
        .from("receipts")
        .select("id")
        .eq("user_id", job.user_id)
        .eq("line_message_id", job.line_message_id)
        .maybeSingle();
      if (raced) return raced.id as string;
    }
    console.error("Receipt metadata insert failed", insertError.code);
    throw new Error("RECEIPT_METADATA_FAILED");
  }

  return inserted.id as string;
}

async function enqueueExtraction(receiptId: string, userId: string): Promise<void> {
  const { error } = await getSupabaseAdmin().rpc("enqueue_receipt_job", {
    p_receipt_id: receiptId,
    p_user_id: userId,
  });
  if (error) {
    console.error("enqueue receipt extraction failed", error.code);
    throw new Error("RECEIPT_EXTRACTION_QUEUE_FAILED");
  }
}

export async function processNextReceiptIngestionJob(): Promise<ReceiptIngestionResult> {
  const job = await claimReceiptIngestionJob();
  if (!job) return { status: "no_jobs" };

  try {
    const image = await downloadLineImage(job.line_message_id);
    const receiptId = await findOrCreateReceipt(job, image);
    await enqueueExtraction(receiptId, job.user_id);

    const completed = await completeReceiptIngestionJob(
      job.id,
      job.lease_token,
      receiptId,
    );
    return completed ? { status: "stored", receiptId } : { status: "lease_expired" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code = /^[A-Z0-9_]{1,40}$/.test(message) ? message : "INGESTION_FAILED";
    const delay = code === "LINE_API_429" ? 300 : 60;
    const updated = await failReceiptIngestionJob(job.id, job.lease_token, code, delay);
    if (!updated) return { status: "lease_expired" };
    return job.attempts >= job.max_attempts
      ? { status: "failed" }
      : { status: "retry_scheduled" };
  }
}

