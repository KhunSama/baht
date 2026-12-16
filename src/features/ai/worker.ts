
import "server-only";

import { claimAiJob, completeAiJob, failAiJob, finalizeAiProposal } from "./jobs";
import { processTransaction } from "./process-transaction";
import { createTransactionProposal } from
  "@/features/transactions/proposals";

export type WorkerResult =
  | { status: "no_jobs" }
  | { status: "proposal_created"; proposalId: string }
  | { status: "needs_clarification" }
  | { status: "not_transaction" }
  | { status: "retry_scheduled" }
  | { status: "failed" }
  | { status: "lease_expired" };

export async function processNextAiJob(): Promise<WorkerResult> {
  const job = await claimAiJob();

  if (!job) {
    return { status: "no_jobs" };
  }

  if (!job.lease_token) {
    return { status: "failed" };
  }

  try {
    const result = await processTransaction(
      job.user_id,
      job.message_text,
    );

    if (result.status === "not_transaction") {
      const completed = await completeAiJob(
        job.id,
        job.lease_token,
        null,
      );

      return {
        status: completed ? "not_transaction" : "lease_expired",
      };
    }

    if (result.status === "needs_clarification") {
      // The clarification workflow will be added later.
      const completed = await completeAiJob(
        job.id,
        job.lease_token,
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
      job.lease_token,
      proposal.id,
    );

    return completed
      ? { status: "proposal_created", proposalId: proposal.id }
      : { status: "lease_expired" };
  } catch (error) {
    // Do not log message contents, API keys, or raw Gemini errors.
    const status = (error as { status?: unknown })?.status;

    const code =
      status === 429
        ? "GEMINI_RATE_LIMIT"
        : "AI_PROCESSING_ERROR";

    const delay =
      status === 429 ? 300 : 60;

    const updated = await failAiJob(
      job.id,
      job.lease_token,
      code,
      delay,
    );

    return {
      status: updated ? "retry_scheduled" : "lease_expired",
    };
  }
}
