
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

export async function POST(request: NextRequest) {
  // STEP 1: Verify request origin.

  const origin = request.headers.get("origin");

  if (origin !== request.nextUrl.origin) {
    return NextResponse.json(
      { error: "Invalid origin" },
      {
        status: 403,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 2: Apply authentication rate limiting.

  const forwardedIp = request.headers.get(
    "x-vercel-forwarded-for",
  );

  const clientIp = forwardedIp
    ?.split(",")[0]
    ?.trim();

  const identifier = clientIp || "unknown-client";

  let allowedAttempt: boolean;

  try {
    allowedAttempt = await consumeAuthRateLimit(identifier);
  } catch {
    return NextResponse.json(
      {
        error: "Authentication temporarily unavailable",
      },
      {
        status: 503,
        headers: noStoreHeaders,
      },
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

  // STEP 3: Read a bounded request body.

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
        {
          status: 413,
          headers: noStoreHeaders,
        },
      );
    }

    if (error instanceof InvalidRequestBodyError) {
      return NextResponse.json(
        { error: "Invalid request body" },
        {
          status: 400,
          headers: noStoreHeaders,
        },
      );
    }

    return NextResponse.json(
      { error: "Could not read request body" },
      {
        status: 400,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 4: Verify LINE Login configuration.

  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;

  if (!channelId) {
    return NextResponse.json(
      { error: "Authentication unavailable" },
      {
        status: 503,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 5: Parse and validate the request.

  let body: unknown;

  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { error: "Invalid request" },
      {
        status: 400,
        headers: noStoreHeaders,
      },
    );
  }

  const parsed = requestSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid token" },
      {
        status: 400,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 6: Verify the ID token directly with LINE.

  let verification: Response;

  try {
    verification = await fetch(
      "https://api.line.me/oauth2/v2.1/verify",
      {
        method: "POST",
        headers: {
          "Content-Type":
            "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          id_token: parsed.data.idToken,
          client_id: channelId,
        }),
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      },
    );
  } catch {
    return NextResponse.json(
      { error: "LINE verification unavailable" },
      {
        status: 503,
        headers: noStoreHeaders,
      },
    );
  }

  if (!verification.ok) {
    return NextResponse.json(
      { error: "LINE authentication failed" },
      {
        status: 401,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 7: Validate verified token claims.

  let verifiedBody: unknown;

  try {
    verifiedBody = await verification.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid LINE verification response" },
      {
        status: 502,
        headers: noStoreHeaders,
      },
    );
  }

  const verified = verifiedTokenSchema.safeParse(
    verifiedBody,
  );

  if (
    !verified.success ||
    verified.data.aud !== channelId ||
    verified.data.exp <= Math.floor(Date.now() / 1000)
  ) {
    return NextResponse.json(
      { error: "Invalid LINE identity" },
      {
        status: 401,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 8: Resolve the existing Baht account.

  const { data: user, error } = await getSupabaseAdmin()
    .from("users")
    .select("id, line_user_id, is_active")
    .eq("line_user_id", verified.data.sub)
    .maybeSingle();

  if (error) {
    console.error(
      "LINE account lookup failed",
      error.code,
    );

    return NextResponse.json(
      { error: "Account lookup failed" },
      {
        status: 500,
        headers: noStoreHeaders,
      },
    );
  }

  if (!user || !user.is_active) {
    return NextResponse.json(
      { error: "Account not approved" },
      {
        status: 403,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 9: Enforce the LINE allowlist.

  const allowed = new Set(
    (process.env.LINE_ALLOWED_USER_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );

  if (!allowed.has(user.line_user_id)) {
    return NextResponse.json(
      { error: "Account not approved" },
      {
        status: 403,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 10: Create the authenticated Baht session.

  try {
    await createSession({
      userId: user.id,
      lineUserId: user.line_user_id,
    });
  } catch {
    return NextResponse.json(
      { error: "Could not create session" },
      {
        status: 503,
        headers: noStoreHeaders,
      },
    );
  }

  // STEP 11: Authentication successful.

  return NextResponse.json(
    { ok: true },
    {
      headers: noStoreHeaders,
    },
  );
}
