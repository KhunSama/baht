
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

/**
 * Log only safe, structured error metadata.
 * Never log request identifiers, secrets, tokens or raw IPs.
 */
function logSafeError(error: unknown): void {
  if (
    error === null ||
    typeof error !== "object"
  ) {
    console.error("Auth rate limit failed", {
      errorType: typeof error,
    });
    return;
  }

  const value = error as Record<string, unknown>;

  const safeString = (field: unknown): string | undefined =>
    typeof field === "string"
      ? field.slice(0, 300)
      : undefined;

  console.error("Auth rate limit failed", {
    name: safeString(value.name),
    code: safeString(value.code),
    message: safeString(value.message),
    details: safeString(value.details),
    hint: safeString(value.hint),
    status:
      typeof value.status === "number"
        ? value.status
        : undefined,
  });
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
