import "server-only";
import { processNextAiJob } from "@/features/ai/worker";
import { processNextLineDelivery } from "@/features/line/delivery-worker";
import { processNextReceiptIngestionJob } from "@/features/receipts/service";

const BATCH = 3;

/** Receipt ingestion is independent from Gemini AI processing. */
export async function runWorkers() {
  let receiptJobs = 0;
  let jobs = 0;
  let sent = 0;

  while (receiptJobs < BATCH) {
    const result = await processNextReceiptIngestionJob();
    if (result.status === "no_jobs") break;
    receiptJobs += 1;
  }

  if (process.env.AI_WORKER_ENABLED === "true") {
    while (jobs < BATCH && (await processNextAiJob()).status !== "no_jobs") {
      jobs += 1;
    }
    while (
      sent < BATCH &&
      (await processNextLineDelivery()).status !== "no_deliveries"
    ) {
      sent += 1;
    }
  }

  return { receiptJobs, jobs, sent };
}
