import "server-only";

import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { z } from "zod";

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

export async function createSession(
  session: BahtSession,
): Promise<void> {
  const payload = sessionSchema.parse(session);

  const token = await new SignJWT({
    lineUserId: payload.lineUserId,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.userId)
    .setIssuedAt()
    .setExpirationTime("1h")
    .setIssuer("baht")
    .setAudience("baht-dashboard")
    .sign(sessionKey());

  (await cookies()).set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_SECONDS,
  });
}

export async function getSession():
  Promise<BahtSession | null> {
  const token = (await cookies()).get(COOKIE_NAME)?.value;

  if (!token) return null;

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

    return sessionSchema.parse({
      userId: payload.sub,
      lineUserId: payload.lineUserId,
    });
  } catch {
    return null;
  }
}

export async function deleteSession(): Promise<void> {
  (await cookies()).delete(COOKIE_NAME);
}
