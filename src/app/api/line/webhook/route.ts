
import { after, NextRequest, NextResponse } from "next/server";
import { handleLineEvents } from "@/features/line/service";
import { runWorkers } from "@/features/workers/run-workers";
import { getLineEnv } from "@/lib/env";
import {
  parseLineEvents,
  webhookBodySchema,
} from "@/lib/line/events";
import { verifyLineSignature } from "@/lib/line/signature";
import {
  readLimitedBody,
  RequestBodyTooLargeError,
  InvalidRequestBodyError,
} from "@/lib/http/read-limited-body";

export const maxDuration = 60;

const MAX_WEBHOOK_BODY_BYTES = 1_048_576;

function fail(status: number, code: string, message: string) {
  return NextResponse.json(
    { data: null, error: { code, message } },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}

/**
 * LINE Messaging API webhook.
 *
 * Processing order:
 * 1. Load configuration.
 * 2. Read a bounded raw request body.
 * 3. Verify LINE signature.
 * 4. Parse and validate JSON.
 * 5. Process verified events.
 */
export async function POST(request: NextRequest) {
  let channelSecret: string;

  try {
    channelSecret = getLineEnv().LINE_CHANNEL_SECRET;
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "LINE env error",
    );

    return fail(
      500,
      "SERVER_MISCONFIGURED",
      "The server is not configured.",
    );
  }

  let rawBody: string;

  try {
    rawBody = await readLimitedBody(
      request,
      MAX_WEBHOOK_BODY_BYTES,
    );
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return fail(
        413,
        "PAYLOAD_TOO_LARGE",
        "The request body exceeds the allowed size.",
      );
    }

    if (error instanceof InvalidRequestBodyError) {
      return fail(
        400,
        "INVALID_BODY",
        "The request body is invalid.",
      );
    }

    return fail(
      400,
      "INVALID_BODY",
      "The request body could not be read.",
    );
  }

  // Verify the exact raw body before parsing JSON.
  if (
    !verifyLineSignature(
      rawBody,
      request.headers.get("x-line-signature"),
      channelSecret,
    )
  ) {
    console.warn("[LINE WEBHOOK] Signature verification failed", {
      hasSignature: Boolean(
        request.headers.get("x-line-signature"),
      ),
      bodyLength: Buffer.byteLength(rawBody, "utf8"),
      host: request.headers.get("host"),
      deployment: process.env.VERCEL_URL ?? "unknown",
    });
    return fail(
      401,
      "INVALID_SIGNATURE",
      "Invalid signature.",
    );
  }

  let json: unknown;

  try {
    json = JSON.parse(rawBody);
  } catch {
    return fail(
      400,
      "INVALID_JSON",
      "The request body is not valid JSON.",
    );
  }

  const body = webhookBodySchema.safeParse(json);

  if (!body.success) {
    return fail(
      400,
      "VALIDATION_ERROR",
      "The request could not be processed.",
    );
  }

  const { events, invalidCount } = parseLineEvents(
    body.data.events,
  );

  const summary = await handleLineEvents(events);

  console.log("LINE webhook handled", {
    ...summary,
    invalid: invalidCount,
  });

  // Start background workers after responding to LINE.
  if (summary.processed > 0) {
    after(async () => {
      try {
        await runWorkers();
      } catch (error) {
        console.error(
          "Background worker failed",
          error instanceof Error
            ? error.message
            : "unknown error",
        );
      }
    });
  }

  if (summary.failed > 0) {
    return fail(
      500,
      "PROCESSING_FAILED",
      "Some events could not be processed.",
    );
  }

  return NextResponse.json(
    { data: { ...summary }, error: null },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
