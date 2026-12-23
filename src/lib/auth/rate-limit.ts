
import "server-only";

import { createHmac } from "node:crypto";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const resultSchema = z.boolean();

const WINDOW_SECONDS = 300;
const MAX_ATTEMPTS = 10;

/**
 * Hash an identifier before storing it in Supabase.
 * The raw IP address is never written to the rate-limit table.
 */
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
 * Check and consume one login attempt.
 *
 * The identifier must be derived from a trusted source,
 * not an arbitrary client-supplied user ID.
 */
export async function consumeAuthRateLimit(
  identifier: string,
): Promise<boolean> {
  const bucketKey = hashIdentifier(`line-login:${identifier}`);

  const { data, error } = await getSupabaseAdmin().rpc(
    "check_auth_rate_limit",
    {
      p_bucket_key: bucketKey,
      p_limit: MAX_ATTEMPTS,
      p_window_seconds: WINDOW_SECONDS,
    },
  );

  if (error) {
    console.error("Auth rate limit failed", error.code);
    throw new Error("Rate limiter unavailable");
  }

  return resultSchema.parse(data);
}
