import "server-only";
import { processNextAiJob } from "@/features/ai/worker";
import { processNextLineDelivery } from "@/features/line/delivery-worker";

const BATCH = 3;

/** Process queued messages, then send the confirmations they produced. */
export async function runWorkers() {
  if (process.env.AI_WORKER_ENABLED !== "true") return { jobs: 0, sent: 0 };

  let jobs = 0;
  let sent = 0;
  while (jobs < BATCH && (await processNextAiJob()).status !== "no_jobs") {
    jobs += 1;
  }
  while (
    sent < BATCH &&
    (await processNextLineDelivery()).status !== "no_deliveries"
  ) {
    sent += 1;
  }
  return { jobs, sent };
}
