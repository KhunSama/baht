
import "server-only";

import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const USER_DAILY_LIMIT = 100;
const GLOBAL_DAILY_LIMIT = 500;

const uuidSchema = z.string().uuid();

const usageDateSchema = z.string().regex(
  /^\d{4}-\d{2}-\d{2}$/,
);

const tokenCountSchema = z.number()
  .int()
  .nonnegative()
  .max(10_000_000);

const reserveResultSchema = z.object({
  allowed: z.boolean(),
  usage_date: usageDateSchema,
  request_id: uuidSchema.nullable(),
});

export type GeminiReservation = {
  requestId: string;
  usageDate: string;
};

export class AiQuotaExceededError extends Error {
  constructor() {
    super("AI usage quota exceeded");
    this.name = "AiQuotaExceededError";
  }
}

export class AiUsageAccountingError extends Error {
  constructor() {
    super("Gemini usage accounting failed");
    this.name = "AiUsageAccountingError";
  }
}

/**
 * Reserve one Gemini request before contacting Google.
 *
 * PostgreSQL atomically enforces user and global quotas
 * and creates a unique usage ledger reservation.
 */
export async function reserveGeminiRequest(
  userId: string,
): Promise<GeminiReservation> {
  uuidSchema.parse(userId);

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

    throw new Error(
      "AI usage verification unavailable",
    );
  }

  const parsed = reserveResultSchema.parse(data);

  if (!parsed.allowed) {
    if (parsed.request_id !== null) {
      throw new Error(
        "Invalid rejected Gemini reservation",
      );
    }

    throw new AiQuotaExceededError();
  }

  if (!parsed.request_id) {
    throw new Error(
      "Gemini reservation ID missing",
    );
  }

  return {
    requestId: parsed.request_id,
    usageDate: parsed.usage_date,
  };
}

/**
 * Record actual Gemini token consumption.
 *
 * The request ID makes accounting idempotent.
 *
 * Identical retries do not increment counters twice.
 * Conflicting retries are rejected by PostgreSQL.
 *
 * Accounting failures are propagated so the worker
 * can retry accounting without repeating Gemini calls.
 */
export async function recordGeminiUsage(
  requestId: string,
  inputTokens: number,
  outputTokens: number,
): Promise<void> {
  uuidSchema.parse(requestId);

  const input = tokenCountSchema.parse(inputTokens);
  const output = tokenCountSchema.parse(outputTokens);

  const { data, error } = await getSupabaseAdmin().rpc(
    "record_gemini_token_usage",
    {
      p_request_id: requestId,
      p_input_tokens: input,
      p_output_tokens: output,
    },
  );

  if (error) {
    console.error(
      "Gemini token accounting failed",
      error.code,
    );

    throw new AiUsageAccountingError();
  }

  const recorded = z.boolean().parse(data);

  if (!recorded) {
    throw new AiUsageAccountingError();
  }
}
