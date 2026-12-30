
import "server-only";

import { createHmac } from "node:crypto";
import { z } from "zod";

import { getSupabaseAdmin } from "@/lib/supabase/server";

const resultSchema = z.boolean();

const WINDOW_SECONDS = 60;
const MAX_REQUESTS = 120;

/**
 * Apply a separate rate-limit bucket for each user and endpoint.
 * Raw user identifiers are never stored in the database.
 */
export async function consumeDashboardRateLimit(
  userId: string,
  endpoint: string,
): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    throw new Error("Invalid dashboard user identifier");
  }

  if (!["summary", "transactions", "categories", "trends"].includes(endpoint)) {
    throw new Error("Invalid dashboard endpoint");
  }

  const secret = process.env.AUTH_RATE_LIMIT_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("Dashboard rate limit configuration unavailable");
  }

  const bucketKey = createHmac("sha256", secret)
    .update(`dashboard:${endpoint}:${userId}`)
    .digest("hex");

  const { data, error } = await getSupabaseAdmin().rpc(
    "check_auth_rate_limit",
    {
      p_bucket_key: bucketKey,
      p_limit: MAX_REQUESTS,
      p_window_seconds: WINDOW_SECONDS,
    },
  );

  if (error) {
    console.error("Dashboard rate limit failed", error.code);
    throw new Error("Dashboard rate limiter unavailable");
  }

  return resultSchema.parse(data);
}
