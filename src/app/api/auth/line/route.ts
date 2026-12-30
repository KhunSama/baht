
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { consumeAuthRateLimit } from "@/lib/auth/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { createSession } from "@/lib/auth/session";

import {
  readLimitedBody,
  RequestBodyTooLargeError,
  InvalidRequestBodyError,
} from "@/lib/http/read-limited-body";

const MAX_LOGIN_BODY_BYTES = 16 * 1024;

const requestSchema = z.object({
  idToken: z.string().min(1).max(10000),
});

const verifiedTokenSchema = z.object({
  iss: z.literal("https://access.line.me"),
  sub: z.string().min(1),
  aud: z.string(),
  exp: z.number(),
});

const noStoreHeaders = {
  "Cache-Control": "no-store",
};

function logFailure(stage: string, error?: unknown) {
  const safeError =
    error instanceof Error
      ? error.message
      : "Unknown error";

  console.error(`[LINE AUTH] ${stage}:`, safeError);
}

export async function POST(request: NextRequest) {
  // STEP 1: Verify origin.
  const origin = request.headers.get("origin");

  if (origin !== request.nextUrl.origin) {
    return NextResponse.json(
      { error: "Invalid origin" },
      { status: 403, headers: noStoreHeaders },
    );
  }

  // STEP 2: Rate limiting.
  const forwardedIp = request.headers.get(
    "x-vercel-forwarded-for",
  );

  const identifier =
    forwardedIp?.split(",")[0]?.trim() || "unknown-client";

  let allowedAttempt: boolean;

  try {
    allowedAttempt = await consumeAuthRateLimit(identifier);
  } catch (error) {
    logFailure("RATE_LIMIT_FAILED", error);

    return NextResponse.json(
      { error: "Authentication temporarily unavailable" },
      { status: 503, headers: noStoreHeaders },
    );
  }

  if (!allowedAttempt) {
    return NextResponse.json(
      { error: "Too many login attempts" },
      {
        status: 429,
        headers: {
          ...noStoreHeaders,
          "Retry-After": "300",
        },
      },
    );
  }

  // STEP 3: Read bounded body.
  let rawBody: string;

  try {
    rawBody = await readLimitedBody(
      request,
      MAX_LOGIN_BODY_BYTES,
    );
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json(
        { error: "Request body too large" },
        { status: 413, headers: noStoreHeaders },
      );
    }

    if (error instanceof InvalidRequestBodyError) {
      return NextResponse.json(
        { error: "Invalid request body" },
        { status: 400, headers: noStoreHeaders },
      );
    }

    return NextResponse.json(
      { error: "Could not read request body" },
      { status: 400, headers: noStoreHeaders },
    );
  }

  // STEP 4: LINE configuration.
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;

  if (!channelId) {
    logFailure("MISSING_LINE_LOGIN_CHANNEL_ID");

    return NextResponse.json(
      { error: "Authentication unavailable" },
      { status: 503, headers: noStoreHeaders },
    );
  }

  // STEP 5: Parse request.
  let body: unknown;

  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { error: "Invalid request" },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const parsed = requestSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid token" },
      { status: 400, headers: noStoreHeaders },
    );
  }

  // STEP 6: Verify LINE token.
  let verification: Response;

  try {
    verification = await fetch(
      "https://api.line.me/oauth2/v2.1/verify",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          id_token: parsed.data.idToken,
          client_id: channelId,
        }),
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      },
    );
  } catch (error) {
    logFailure("LINE_VERIFICATION_REQUEST_FAILED", error);

    return NextResponse.json(
      { error: "LINE verification unavailable" },
      { status: 503, headers: noStoreHeaders },
    );
  }

  if (!verification.ok) {
    logFailure("LINE_VERIFICATION_REJECTED", {
      status: verification.status,
    });

    return NextResponse.json(
      { error: "LINE authentication failed" },
      { status: 401, headers: noStoreHeaders },
    );
  }

  // STEP 7: Validate claims.
  let verifiedBody: unknown;

  try {
    verifiedBody = await verification.json();
  } catch (error) {
    logFailure("INVALID_LINE_VERIFICATION_RESPONSE", error);

    return NextResponse.json(
      { error: "Invalid LINE verification response" },
      { status: 502, headers: noStoreHeaders },
    );
  }

  const verified = verifiedTokenSchema.safeParse(verifiedBody);

  if (
    !verified.success ||
    verified.data.aud !== channelId ||
    verified.data.exp <= Math.floor(Date.now() / 1000)
  ) {
    logFailure("INVALID_LINE_IDENTITY");

    return NextResponse.json(
      { error: "Invalid LINE identity" },
      { status: 401, headers: noStoreHeaders },
    );
  }

  // STEP 8: Resolve Baht account.
  let userResult;

  try {
    userResult = await getSupabaseAdmin()
      .from("users")
      .select("id, line_user_id, is_active")
      .eq("line_user_id", verified.data.sub)
      .maybeSingle();
  } catch (error) {
    logFailure("SUPABASE_ACCOUNT_LOOKUP_FAILED", error);

    return NextResponse.json(
      { error: "Account lookup unavailable" },
      { status: 503, headers: noStoreHeaders },
    );
  }

  const { data: user, error } = userResult;

  if (error) {
    logFailure("SUPABASE_ACCOUNT_LOOKUP_ERROR", {
      code: error.code,
    });

    return NextResponse.json(
      { error: "Account lookup failed" },
      { status: 500, headers: noStoreHeaders },
    );
  }

  if (!user || !user.is_active) {
    return NextResponse.json(
      { error: "Account not approved" },
      { status: 403, headers: noStoreHeaders },
    );
  }

  // STEP 9: Allowlist.
  const allowed = new Set(
    (process.env.LINE_ALLOWED_USER_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );

  if (!allowed.has(user.line_user_id)) {
    return NextResponse.json(
      { error: "Account not approved" },
      { status: 403, headers: noStoreHeaders },
    );
  }

  // STEP 10: Create session.
  try {
    await createSession({
      userId: user.id,
      lineUserId: user.line_user_id,
    });
  } catch (error) {
    logFailure("SESSION_CREATION_FAILED", error);

    return NextResponse.json(
      { error: "Could not create session" },
      { status: 503, headers: noStoreHeaders },
    );
  }

  return NextResponse.json(
    { ok: true },
    { headers: noStoreHeaders },
  );
}
