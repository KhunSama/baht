
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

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
  // Restrict browser-initiated authentication to this origin.
  const origin = request.headers.get("origin");

  if (origin !== request.nextUrl.origin) {
    return NextResponse.json(
      { error: "Invalid origin" },
      { status: 403 },
    );
  }

  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;

  if (!channelId) {
    return NextResponse.json(
      { error: "Authentication unavailable" },
      { status: 503 },
    );
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request" },
      { status: 400 },
    );
  }

  const parsed = requestSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid token" },
      { status: 400 },
    );
  }

  // Verify the raw ID token with LINE, not a
  // browser-supplied profile or decoded payload.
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
      { status: 503 },
    );
  }

  if (!verification.ok) {
    return NextResponse.json(
      { error: "LINE authentication failed" },
      { status: 401 },
    );
  }

  const verified = verifiedTokenSchema.safeParse(
    await verification.json(),
  );

  if (
    !verified.success ||
    verified.data.aud !== channelId ||
    verified.data.exp <= Math.floor(Date.now() / 1000)
  ) {
    return NextResponse.json(
      { error: "Invalid LINE identity" },
      { status: 401 },
    );
  }

  // Resolve the existing Baht account.
  const { data: user, error } = await getSupabaseAdmin()
    .from("users")
    .select("id, line_user_id, is_active")
    .eq("line_user_id", verified.data.sub)
    .maybeSingle();

  if (error) {
    return NextResponse.json(
      { error: "Account lookup failed" },
      { status: 500 },
    );
  }

  if (!user || !user.is_active) {
    return NextResponse.json(
      { error: "Account not approved" },
      { status: 403 },
    );
  }

  // Existing bot allowlist remains the source of
  // approval. Do not grant access merely because
  // a user row exists.
  const allowed = new Set(
    (process.env.LINE_ALLOWED_USER_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );

  if (!allowed.has(user.line_user_id)) {
    return NextResponse.json(
      { error: "Account not approved" },
      { status: 403 },
    );
  }

  await createSession({
    userId: user.id,
    lineUserId: user.line_user_id,
  });

  return NextResponse.json({
    ok: true,
  });
}
