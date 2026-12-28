import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { processNextAiJob } from "@/features/ai/worker";
import { processNextLineDelivery } from "@/features/line/delivery-worker";
import { runWorkers } from "@/features/workers/run-workers";

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.AI_WORKER_SECRET;

  if (!secret || secret.length < 32) {
    return false;
  }

  const header = request.headers.get("authorization");

  if (!header?.startsWith("Bearer ")) {
    return false;
  }

  const provided = header.slice(7);

  const expectedHash = createHash("sha256").update(secret).digest();

  const providedHash = createHash("sha256").update(provided).digest();

  return timingSafeEqual(expectedHash, providedHash);
}

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const noStore = { "Cache-Control": "no-store" };

  if (!isAuthorized(request)) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: noStore },
    );
  }

  // Explicitly opt in to processing a queued job.
  // An ordinary authentication check must not trigger AI calls.
  const mode = request.headers.get("x-baht-worker-mode");
  if (mode !== "process-one" && mode !== "deliver-one" && mode !== "run-all") {
    return NextResponse.json(
      {
        ok: true,
        status: "worker_authenticated",
      },
      { headers: noStore },
    );
  }

  // Keep live AI processing disabled until delivery
  // tracking and retry safeguards are complete.
  if (process.env.AI_WORKER_ENABLED !== "true") {
    return NextResponse.json(
      { error: "Worker processing is disabled" },
      { status: 503, headers: noStore },
    );
  }

  const result =
    mode === "run-all"
      ? await runWorkers()
      : mode === "deliver-one"
        ? await processNextLineDelivery()
        : await processNextAiJob();

  return NextResponse.json(
    {
      ok: true,
      ...result,
    },
    { headers: noStore },
  );
}
