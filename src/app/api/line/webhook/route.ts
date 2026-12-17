import { after, NextRequest, NextResponse } from "next/server";
import { handleLineEvents } from "@/features/line/service";
import { runWorkers } from "@/features/workers/run-workers";
import { getLineEnv } from "@/lib/env";
import { parseLineEvents, webhookBodySchema } from "@/lib/line/events";
import { verifyLineSignature } from "@/lib/line/signature";

// Allow the work scheduled with after() enough time to finish.
export const maxDuration = 60;

// Response shape follows context.md section 10.6: { data, error }.
function fail(status: number, code: string, message: string) {
  return NextResponse.json(
    { data: null, error: { code, message } },
    { status },
  );
}

/**
 * LINE Messaging API webhook (context.md section 6.2).
 *
 * Order matters:
 *  1. Read the RAW body (the signature covers the exact bytes LINE sent).
 *  2. Verify the signature. Nothing else happens before this passes.
 *  3. Only then parse and process the events.
 */
export async function POST(request: NextRequest) {
  let channelSecret: string;
  try {
    channelSecret = getLineEnv().LINE_CHANNEL_SECRET;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "LINE env error");
    return fail(500, "SERVER_MISCONFIGURED", "The server is not configured.");
  }

  const rawBody = await request.text();

  if (
    !verifyLineSignature(
      rawBody,
      request.headers.get("x-line-signature"),
      channelSecret,
    )
  ) {
    return fail(401, "INVALID_SIGNATURE", "Invalid signature.");
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return fail(400, "INVALID_JSON", "The request body is not valid JSON.");
  }

  const body = webhookBodySchema.safeParse(json);
  if (!body.success) {
    return fail(400, "VALIDATION_ERROR", "The request could not be processed.");
  }

  // LINE's "Verify" button in the console sends an empty events array.
  const { events, invalidCount } = parseLineEvents(body.data.events);
  const summary = await handleLineEvents(events);

  console.log("LINE webhook handled", { ...summary, invalid: invalidCount });

  // Runs after the response is sent, so LINE still gets a quick answer.
  if (summary.processed > 0) {
    after(async () => {
      try {
        await runWorkers();
      } catch (error) {
        console.error(
          "Background worker failed",
          error instanceof Error ? error.message : "unknown error",
        );
      }
    });
  }

  // If something failed, answer 500 so LINE can redeliver (when redelivery is
  // enabled). Events that already succeeded are skipped on redelivery thanks
  // to idempotency, so this is safe.
  if (summary.failed > 0) {
    return fail(
      500,
      "PROCESSING_FAILED",
      "Some events could not be processed.",
    );
  }

  return NextResponse.json({ data: { ...summary }, error: null });
}
