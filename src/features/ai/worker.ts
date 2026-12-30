
import "server-only";

import {
  claimAiJob,
  completeAiJob,
  failAiJob,
  finalizeAiProposal,
  deferAiJob,
  type AiJob,
} from "./jobs";

import {
  processTransaction,
  AiStageLeaseExpiredError,
} from "./process-transaction";

import { AiQuotaExceededError } from "./usage";

import {
  cancelTransactionProposal,
  createTransactionProposal,
  getTransactionProposal,
} from "@/features/transactions/proposals";

import { messages } from "@/features/line/messages";
import { pushMessages } from "@/lib/line/client";

export type WorkerResult =
  | { status: "no_jobs" }
  | { status: "proposal_created"; proposalId: string }
  | { status: "needs_clarification" }
  | { status: "not_transaction" }
  | { status: "retry_scheduled" }
  | { status: "quota_deferred" }
  | { status: "failed" }
  | { status: "lease_expired" };

function notify(
  job: AiJob,
  text: string,
  retryKey: string = job.id,
): Promise<void> {
  return pushMessages(
    job.line_user_id,
    [{ type: "text", text }],
    retryKey,
  );
}

async function buildInput(job: AiJob): Promise<string | null> {
  if (!job.edit_proposal_id) return job.message_text;

  const old = await getTransactionProposal(
    job.user_id,
    job.edit_proposal_id,
  );

  if (!old) return null;

  const outcome = await cancelTransactionProposal(
    job.user_id,
    old.id,
  );

  if (
    outcome !== "cancelled" &&
    outcome !== "already_cancelled"
  ) {
    return null;
  }

  return [
    "Correct this transaction. Keep every field the correction does not mention.",
    `Original: ${JSON.stringify({
      type: old.type,
      amount: old.amount,
      description: old.description,
      date: old.transaction_date,
    })}`,
    `Correction: ${job.message_text}`,
  ].join("\n");
}

async function handleQuotaExhaustion(
  job: AiJob,
): Promise<WorkerResult> {
  if (!job.lease_token) {
    return { status: "failed" };
  }

  const deferred = await deferAiJob(
    job.id,
    job.lease_token,
  );

  if (!deferred) {
    return { status: "lease_expired" };
  }

  await notify(
    job,
    [
      "⏳ ขณะนี้ Baht ใช้โควตา AI ประจำวันครบแล้ว",
      "",
      "ระบบจะพักการประมวลผลรายการของคุณไว้ชั่วคราว และจะกลับมาประมวลผลอีกครั้งหลังเที่ยงคืนตามเวลาประเทศไทย",
      "",
      "ขอบคุณที่ใช้ Baht 💜",
    ].join("\n"),
    job.lease_token,
  ).catch(() => undefined);

  return { status: "quota_deferred" };
}

export async function processNextAiJob(): Promise<WorkerResult> {
  const job = await claimAiJob();

  if (!job) {
    return { status: "no_jobs" };
  }

  if (!job.lease_token) {
    return { status: "failed" };
  }

  const leaseToken = job.lease_token;

  try {
    const input = await buildInput(job);

    if (input === null) {
      await notify(job, messages.editUnavailable);

      const completed = await completeAiJob(
        job.id,
        leaseToken,
        null,
      );

      return {
        status: completed ? "not_transaction" : "lease_expired",
      };
    }

    const result = await processTransaction(
      job,
      leaseToken,
      input,
      new Date(job.created_at),
    );

    if (result.status === "not_transaction") {
      await notify(job, messages.notTransaction);

      const completed = await completeAiJob(
        job.id,
        leaseToken,
        null,
      );

      return {
        status: completed ? "not_transaction" : "lease_expired",
      };
    }

    if (result.status === "needs_clarification") {
      await notify(job, messages.needsClarification);

      const completed = await completeAiJob(
        job.id,
        leaseToken,
        null,
      );

      return {
        status: completed
          ? "needs_clarification"
          : "lease_expired",
      };
    }

    if (
      result.amount === null ||
      result.date === null ||
      result.categoryId === null
    ) {
      throw new Error("Incomplete validated transaction");
    }

    const proposal = await createTransactionProposal({
      userId: job.user_id,
      lineMessageId: job.line_message_id,
      type: result.type,
      amount: result.amount,
      description: result.description,
      categoryId: result.categoryId,
      transactionDate: result.date,
    });

    const completed = await finalizeAiProposal(
      job.id,
      leaseToken,
      proposal.id,
    );

    return completed
      ? {
          status: "proposal_created",
          proposalId: proposal.id,
        }
      : { status: "lease_expired" };

  } catch (error) {
    if (error instanceof AiStageLeaseExpiredError) {
      return { status: "lease_expired" };
    }

    if (error instanceof AiQuotaExceededError) {
      return handleQuotaExhaustion(job);
    }

    const status = (
      error as { status?: unknown } | null
    )?.status;

    const code =
      status === 429
        ? "GEMINI_RATE_LIMIT"
        : "AI_PROCESSING_ERROR";

    const delay = status === 429 ? 300 : 60;

    const updated = await failAiJob(
      job.id,
      leaseToken,
      code,
      delay,
    );

    if (!updated) {
      return { status: "lease_expired" };
    }

    if (job.attempts >= job.max_attempts) {
      await notify(
        job,
        messages.processingFailed,
      ).catch(() => undefined);

      return { status: "failed" };
    }

    return { status: "retry_scheduled" };
  }
}
