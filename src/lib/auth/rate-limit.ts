
import "server-only";

import { createHmac } from "node:crypto";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const resultSchema = z.boolean();

const WINDOW_SECONDS = 300;
const MAX_ATTEMPTS = 10;

function hashIdentifier(identifier: string): string {
  const secret = process.env.AUTH_RATE_LIMIT_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("Rate limit configuration unavailable");
  }

  return createHmac("sha256", secret)
    .update(identifier)
    .digest("hex");
}

function logSafeError(error: unknown): void {
  if (error instanceof Error) {
    const details = error as Error & {
      code?: unknown;
      status?: unknown;
      cause?: unknown;
    };

    const cause = details.cause;

    console.error("Auth rate limit failed", {
      name: details.name,
      code: details.code,
      status: details.status,
      message: details.message.slice(0, 300),
      causeName:
        cause instanceof Error ? cause.name : undefined,
      causeCode:
        cause && typeof cause === "object" && "code" in cause
          ? String(cause.code).slice(0, 80)
          : undefined,
    });

    return;
  }

  console.error("Auth rate limit failed: unknown error type");
}

export async function consumeAuthRateLimit(
  identifier: string,
): Promise<boolean> {
  const bucketKey = hashIdentifier(
    `line-login:${identifier}`,
  );

  let result;

  try {
    result = await getSupabaseAdmin().rpc(
      "check_auth_rate_limit",
      {
        p_bucket_key: bucketKey,
        p_limit: MAX_ATTEMPTS,
        p_window_seconds: WINDOW_SECONDS,
      },
    );
  } catch (error) {
    logSafeError(error);
    throw new Error("Rate limiter unavailable");
  }

  if (result.error) {
    logSafeError(result.error);
    throw new Error("Rate limiter unavailable");
  }

  try {
    return resultSchema.parse(result.data);
  } catch {
    console.error(
      "Auth rate limit returned an invalid response",
    );

    throw new Error("Rate limiter unavailable");
  }
}
