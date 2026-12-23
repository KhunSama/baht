
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { consumeAuthRateLimit } from "@/lib/auth/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { createSession } from "@/lib/auth/session";

const requestSchema = z.object({
  idToken: z.string().min(1).max(10000),
});

const verifiedTokenSchema = z.object({
  iss: z.literal("https://access.line.me"),
  sub: z.string().min(1),
  aud: z.string(),
  exp: z.number(),
});

export async function POST(request: NextRequest) {
  /**
   * STEP 1 — Origin verification.
   *
   * Only allow authentication requests originating
   * from Baht's own application.
   */
  const origin = request.headers.get("origin");

  if (origin !== request.nextUrl.origin) {
    return NextResponse.json(
      { error: "Invalid origin" },
      {
        status: 403,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 2 — Authentication rate limiting.
   *
   * Use Vercel's forwarding header as the client
   * identifier. Never accept a userId from the browser.
   *
   * The database stores only a keyed hash of this
   * identifier, not the original IP address.
   */
  const forwardedIp = request.headers.get(
    "x-vercel-forwarded-for",
  );

  const clientIp = forwardedIp?.split(",")[0]?.trim();

  // Requests without a usable IP share one bucket.
  const identifier = clientIp || "unknown-client";

  let allowedAttempt: boolean;

  try {
    allowedAttempt = await consumeAuthRateLimit(identifier);
  } catch {
    // Fail closed if the limiter is unavailable.
    return NextResponse.json(
      {
        error: "Authentication temporarily unavailable",
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  if (!allowedAttempt) {
    return NextResponse.json(
      {
        error: "Too many login attempts",
      },
      {
        status: 429,
        headers: {
          "Retry-After": "300",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 3 — Verify LINE Login configuration.
   */
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;

  if (!channelId) {
    return NextResponse.json(
      { error: "Authentication unavailable" },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 4 — Parse and validate request body.
   */
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request" },
      {
        status: 400,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  const parsed = requestSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid token" },
      {
        status: 400,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 5 — Verify the ID token directly with LINE.
   *
   * Never trust a decoded token or browser-provided
   * LINE user ID without server-side verification.
   */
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
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  if (!verification.ok) {
    return NextResponse.json(
      { error: "LINE authentication failed" },
      {
        status: 401,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 6 — Validate verified token claims.
   */
  let verifiedBody: unknown;

  try {
    verifiedBody = await verification.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid LINE verification response" },
      {
        status: 502,
        headers: {
          "Cache-Control": "no-store",
        },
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
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 7 — Resolve the existing Baht account.
   *
   * Use only the LINE user ID returned by LINE's
   * verification service.
   */
  const { data: user, error } = await getSupabaseAdmin()
    .from("users")
    .select("id, line_user_id, is_active")
    .eq("line_user_id", verified.data.sub)
    .maybeSingle();

  if (error) {
    console.error("LINE account lookup failed", error.code);

    return NextResponse.json(
      { error: "Account lookup failed" },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  if (!user || !user.is_active) {
    return NextResponse.json(
      { error: "Account not approved" },
      {
        status: 403,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 8 — Enforce the existing LINE allowlist.
   *
   * A database user record alone does not grant access.
   */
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
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 9 — Create the authenticated Baht session.
   */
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
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /**
   * STEP 10 — Authentication successful.
   */
  return NextResponse.json(
    { ok: true },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
