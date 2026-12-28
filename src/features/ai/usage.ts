import "server-only";

import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const USER_DAILY_LIMIT = 100;
const GLOBAL_DAILY_LIMIT = 500;

const tokenCountSchema = z.number()
  .int()
  .nonnegative()
  .max(10_000_000);

const reserveResultSchema = z.object({
  allowed: z.boolean(),
  usage_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export class AiQuotaExceededError extends Error {
  constructor() {
    super("AI usage quota exceeded");
    this.name = "AiQuotaExceededError";
  }
}

/**
 * Reserve one Gemini API request before calling Google.
 *
 * Both the user's and project's daily limits are enforced
 * atomically by PostgreSQL. Returns the Bangkok usage_date
 * so token accounting is attributed to the same day.
 */
export async function reserveGeminiRequest(
  userId: string,
): Promise<string> {
  const { data, error } = await getSupabaseAdmin().rpc(
    "reserve_gemini_request",
    {
      p_user_id: userId,
      p_user_limit: USER_DAILY_LIMIT,
      p_global_limit: GLOBAL_DAILY_LIMIT,
    },
  );

  if (error) {
    console.error(
      "Gemini quota reservation failed",
      error.code,
    );

    throw new Error("AI usage verification unavailable");
  }

  const parsed = reserveResultSchema.parse(data);

  if (!parsed.allowed) {
    throw new AiQuotaExceededError();
  }

  return parsed.usage_date;
}

/**
 * Record actual Gemini token consumption.
 *
 * Token usage is recorded separately from request
 * reservations so failed requests are still counted.
 */
export async function recordGeminiUsage(
  userId: string,
  inputTokens: number,
  outputTokens: number,
  usageDate?: string,
): Promise<void> {
  const input = tokenCountSchema.parse(inputTokens);
  const output = tokenCountSchema.parse(outputTokens);

  const { data, error } = await getSupabaseAdmin().rpc(
    "record_gemini_token_usage",
    {
      p_user_id: userId,
      p_input_tokens: input,
      p_output_tokens: output,
      ...(usageDate ? { p_usage_date: usageDate } : {}),
    },
  );

  if (error) {
    // Do not retry an already completed Gemini request
    // just because token accounting failed.
    console.error(
      "Gemini token accounting failed",
      error.code,
    );

    return;
  }

  if (data !== true) {
    console.error("Gemini token accounting returned false");
  }
}
