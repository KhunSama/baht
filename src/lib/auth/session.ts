
import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { z } from "zod";

import { getSupabaseAdmin } from "@/lib/supabase/server";

const COOKIE_NAME = "baht_session";
const SESSION_SECONDS = 60 * 60;

const sessionSchema = z.object({
  userId: z.uuid(),
  lineUserId: z.string().min(1),
});

export type BahtSession = z.infer<typeof sessionSchema>;

function sessionKey(): Uint8Array {
  const secret = process.env.BAHT_SESSION_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("Session configuration unavailable");
  }

  return new TextEncoder().encode(secret);
}

function hashSessionId(id: string): string {
  return createHash("sha256")
    .update(id)
    .digest("hex");
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
  };
}

/**
 * Create a signed JWT and register its session
 * identifier in Supabase before setting the cookie.
 */
export async function createSession(
  session: BahtSession,
): Promise<void> {
  const payload = sessionSchema.parse(session);

  const sessionId = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = new Date(
    (now + SESSION_SECONDS) * 1000,
  ).toISOString();

  const token = await new SignJWT({
    lineUserId: payload.lineUserId,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.userId)
    .setJti(sessionId)
    .setIssuedAt(now)
    .setExpirationTime(now + SESSION_SECONDS)
    .setIssuer("baht")
    .setAudience("baht-dashboard")
    .sign(sessionKey());

  const { error } = await getSupabaseAdmin()
    .from("user_sessions")
    .insert({
      id_hash: hashSessionId(sessionId),
      user_id: payload.userId,
      expires_at: expiresAt,
    });

  if (error) {
    console.error("Session creation failed", error.code);
    throw new Error("Could not create session");
  }

  (await cookies()).set(COOKIE_NAME, token, {
    ...cookieOptions(),
    maxAge: SESSION_SECONDS,
  });
}

/**
 * Verify JWT signature, claims, expiration,
 * and its active database session.
 */
export async function getSession():
  Promise<BahtSession | null> {
  const token = (await cookies()).get(COOKIE_NAME)?.value;

  if (!token) return null;

  let payload: {
    sub?: string;
    jti?: string;
    lineUserId?: unknown;
  };

  try {
    const verified = await jwtVerify(
      token,
      sessionKey(),
      {
        issuer: "baht",
        audience: "baht-dashboard",
        algorithms: ["HS256"],
      },
    );

    payload = verified.payload;
  } catch {
    return null;
  }

  const parsed = sessionSchema.safeParse({
    userId: payload.sub,
    lineUserId: payload.lineUserId,
  });

  if (!parsed.success || !payload.jti) {
    return null;
  }

  const { data, error } = await getSupabaseAdmin()
    .from("user_sessions")
    .select("user_id, expires_at, revoked_at")
    .eq("id_hash", hashSessionId(payload.jti))
    .eq("user_id", parsed.data.userId)
    .maybeSingle();

  if (error) {
    console.error("Session verification failed", error.code);
    throw new Error("Session verification unavailable");
  }

  if (
    !data ||
    data.revoked_at !== null ||
    Date.parse(data.expires_at) <= Date.now()
  ) {
    return null;
  }

  return parsed.data;
}

/**
 * Revoke the current session in Supabase,
 * then remove its browser cookie.
 */
export async function deleteSession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;

  if (token) {
    try {
      const { payload } = await jwtVerify(
        token,
        sessionKey(),
        {
          issuer: "baht",
          audience: "baht-dashboard",
          algorithms: ["HS256"],
        },
      );

      if (payload.jti && payload.sub) {
        const { error } = await getSupabaseAdmin()
          .from("user_sessions")
          .update({
            revoked_at: new Date().toISOString(),
          })
          .eq("id_hash", hashSessionId(payload.jti))
          .eq("user_id", payload.sub)
          .is("revoked_at", null);

        if (error) {
          console.error("Session revocation failed", error.code);
          throw new Error("Could not revoke session");
        }
      }
    } catch (error) {
      // Invalid or expired JWTs can be cleared locally.
      // A database revocation failure must not be hidden.
      if (
        error instanceof Error &&
        error.message === "Could not revoke session"
      ) {
        throw error;
      }
    }
  }

  cookieStore.delete(COOKIE_NAME);
}
