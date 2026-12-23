
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { createHash } from "node:crypto";

const {
  mockCookies,
  mockCookieStore,
  mockGetSupabaseAdmin,
  mockFrom,
  mockSelect,
  mockInsert,
  mockUpdate,
  mockEq,
  mockIs,
  mockMaybeSingle,
} = vi.hoisted(() => {
  const cookieStore = {
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
  };

  return {
    mockCookies: vi.fn(),
    mockCookieStore: cookieStore,
    mockGetSupabaseAdmin: vi.fn(),
    mockFrom: vi.fn(),
    mockSelect: vi.fn(),
    mockInsert: vi.fn(),
    mockUpdate: vi.fn(),
    mockEq: vi.fn(),
    mockIs: vi.fn(),
    mockMaybeSingle: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));

vi.mock("next/headers", () => ({
  cookies: mockCookies,
}));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
}));

import {
  createSession,
  getSession,
  deleteSession,
} from "@/lib/auth/session";

const SECRET = "test-session-secret-at-least-32-characters-long";
const USER_ID = "058236be-4371-45ca-9473-0480009f1bbc";
const LINE_USER_ID = "U-session-test";
const SESSION_ID = "12345678-1234-4123-8123-123456789abc";

const activeSession = {
  user_id: USER_ID,
  expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  revoked_at: null,
};

async function createTestToken(options?: {
  secret?: string;
  expiration?: number;
  userId?: string;
  lineUserId?: string;
  sessionId?: string;
}) {
  const now = Math.floor(Date.now() / 1000);

  return new SignJWT({
    lineUserId: options?.lineUserId ?? LINE_USER_ID,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(options?.userId ?? USER_ID)
    .setJti(options?.sessionId ?? SESSION_ID)
    .setIssuedAt(now)
    .setExpirationTime(
      options?.expiration ?? now + 3600,
    )
    .setIssuer("baht")
    .setAudience("baht-dashboard")
    .sign(
      new TextEncoder().encode(
        options?.secret ?? SECRET,
      ),
    );
}

function sessionHash(sessionId: string) {
  return createHash("sha256")
    .update(sessionId)
    .digest("hex");
}

beforeEach(() => {
  vi.clearAllMocks();

  process.env.BAHT_SESSION_SECRET = SECRET;

  mockCookies.mockResolvedValue(mockCookieStore);

  const queryChain = {
    eq: mockEq,
    maybeSingle: mockMaybeSingle,
    is: mockIs,
  };

  mockGetSupabaseAdmin.mockReturnValue({
    from: mockFrom,
  });

  mockFrom.mockReturnValue({
    select: mockSelect,
    insert: mockInsert,
    update: mockUpdate,
  });

  mockSelect.mockReturnValue(queryChain);
  mockUpdate.mockReturnValue(queryChain);
  mockEq.mockReturnValue(queryChain);

  mockMaybeSingle.mockResolvedValue({
    data: activeSession,
    error: null,
  });

  mockInsert.mockResolvedValue({
    error: null,
  });

  mockIs.mockResolvedValue({
    error: null,
  });

  mockCookieStore.get.mockReturnValue(undefined);
});

describe("Baht session security", () => {
  it("accepts a valid JWT with an active database session", async () => {
    const token = await createTestToken();

    mockCookieStore.get.mockReturnValue({
      value: token,
    });

    mockMaybeSingle.mockResolvedValue({
      data: activeSession,
      error: null,
    });

    const result = await getSession();

    expect(result).toEqual({
      userId: USER_ID,
      lineUserId: LINE_USER_ID,
    });

    expect(mockFrom).toHaveBeenCalledWith("user_sessions");

    expect(mockEq).toHaveBeenCalledWith(
      "id_hash",
      sessionHash(SESSION_ID),
    );

    expect(mockEq).toHaveBeenCalledWith(
      "user_id",
      USER_ID,
    );
  });

  it("rejects an expired JWT", async () => {
    const now = Math.floor(Date.now() / 1000);

    const token = await createTestToken({
      expiration: now - 60,
    });

    mockCookieStore.get.mockReturnValue({
      value: token,
    });

    const result = await getSession();

    expect(result).toBeNull();

    // Expired JWTs must be rejected before database lookup.
    expect(mockMaybeSingle).not.toHaveBeenCalled();
  });

  it("rejects a revoked database session", async () => {
    const token = await createTestToken();

    mockCookieStore.get.mockReturnValue({
      value: token,
    });

    mockMaybeSingle.mockResolvedValue({
      data: {
        ...activeSession,
        revoked_at: new Date().toISOString(),
      },
      error: null,
    });

    const result = await getSession();

    expect(result).toBeNull();
  });

  it("rejects a forged JWT", async () => {
    const token = await createTestToken({
      secret: "incorrect-secret-that-is-not-the-real-key",
    });

    mockCookieStore.get.mockReturnValue({
      value: token,
    });

    const result = await getSession();

    expect(result).toBeNull();
    expect(mockMaybeSingle).not.toHaveBeenCalled();
  });

  it("rejects a missing session cookie", async () => {
    mockCookieStore.get.mockReturnValue(undefined);

    const result = await getSession();

    expect(result).toBeNull();
    expect(mockMaybeSingle).not.toHaveBeenCalled();
  });

  it("fails closed when database verification fails", async () => {
    const token = await createTestToken();

    mockCookieStore.get.mockReturnValue({
      value: token,
    });

    mockMaybeSingle.mockResolvedValue({
      data: null,
      error: {
        code: "08006",
      },
    });

    await expect(getSession()).rejects.toThrow(
      "Session verification unavailable",
    );
  });

  it("revokes the current session and deletes its cookie", async () => {
    const token = await createTestToken();

    mockCookieStore.get.mockReturnValue({
      value: token,
    });

    await deleteSession();

    expect(mockFrom).toHaveBeenCalledWith("user_sessions");

    expect(mockUpdate).toHaveBeenCalledWith({
      revoked_at: expect.any(String),
    });

    expect(mockEq).toHaveBeenCalledWith(
      "id_hash",
      sessionHash(SESSION_ID),
    );

    expect(mockEq).toHaveBeenCalledWith(
      "user_id",
      USER_ID,
    );

    expect(mockIs).toHaveBeenCalledWith(
      "revoked_at",
      null,
    );

    expect(mockCookieStore.delete).toHaveBeenCalledWith(
      "baht_session",
    );
  });

  it("registers a session before setting its cookie", async () => {
    await createSession({
      userId: USER_ID,
      lineUserId: LINE_USER_ID,
    });

    expect(mockFrom).toHaveBeenCalledWith("user_sessions");

    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: USER_ID,
        expires_at: expect.any(String),
        id_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );

    expect(mockCookieStore.set).toHaveBeenCalledWith(
      "baht_session",
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        sameSite: "lax",
        maxAge: 3600,
      }),
    );
  });

  it("does not set a cookie if session registration fails", async () => {
    mockInsert.mockResolvedValue({
      error: {
        code: "23503",
      },
    });

    await expect(
      createSession({
        userId: USER_ID,
        lineUserId: LINE_USER_ID,
      }),
    ).rejects.toThrow("Could not create session");

    expect(mockCookieStore.set).not.toHaveBeenCalled();
  });
});
