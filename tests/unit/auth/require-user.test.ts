
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetSession,
  mockGetSupabaseAdmin,
  mockFrom,
  mockSelect,
  mockEq,
  mockMaybeSingle,
  queryChain,
} = vi.hoisted(() => {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};

  chain.eq = vi.fn();
  chain.maybeSingle = vi.fn();

  return {
    mockGetSession: vi.fn(),
    mockGetSupabaseAdmin: vi.fn(),
    mockFrom: vi.fn(),
    mockSelect: vi.fn(),
    mockEq: chain.eq,
    mockMaybeSingle: chain.maybeSingle,
    queryChain: chain,
  };
});

vi.mock("server-only", () => ({}));

vi.mock("../../../src/lib/auth/session", () => ({
  getSession: mockGetSession,
}));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
}));

import { requireUser } from "@/lib/auth/require-user";

const USER_ID = "058236be-4371-45ca-9473-0480009f1bbc";
const LINE_USER_ID = "U-require-user-test";

const activeUser = {
  id: USER_ID,
  line_user_id: LINE_USER_ID,
  is_active: true,
};

beforeEach(() => {
  vi.clearAllMocks();

  process.env.LINE_ALLOWED_USER_IDS = LINE_USER_ID;

  mockGetSession.mockResolvedValue({
    userId: USER_ID,
    lineUserId: LINE_USER_ID,
  });

  mockGetSupabaseAdmin.mockReturnValue({
    from: mockFrom,
  });

  mockFrom.mockReturnValue({
    select: mockSelect,
  });

  mockSelect.mockReturnValue(queryChain);
  mockEq.mockReturnValue(queryChain);

  mockMaybeSingle.mockResolvedValue({
    data: activeUser,
    error: null,
  });
});

describe("requireUser security", () => {
  it("accepts an approved active user", async () => {
    const result = await requireUser();

    expect(result).toEqual({
      id: USER_ID,
      lineUserId: LINE_USER_ID,
    });

    expect(mockFrom).toHaveBeenCalledWith("users");
    expect(mockEq).toHaveBeenCalledWith("id", USER_ID);
    expect(mockEq).toHaveBeenCalledWith(
      "line_user_id",
      LINE_USER_ID,
    );
  });

  it("rejects a missing session", async () => {
    mockGetSession.mockResolvedValue(null);

    expect(await requireUser()).toBeNull();

    expect(mockGetSupabaseAdmin).not.toHaveBeenCalled();
  });

  it("rejects a user removed from the allowlist", async () => {
    process.env.LINE_ALLOWED_USER_IDS = "";

    expect(await requireUser()).toBeNull();

    expect(mockGetSupabaseAdmin).not.toHaveBeenCalled();
  });

  it("rejects an inactive user", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: {
        ...activeUser,
        is_active: false,
      },
      error: null,
    });

    expect(await requireUser()).toBeNull();
  });

  it("rejects a missing database user", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });

    expect(await requireUser()).toBeNull();
  });

  it("fails closed when account verification fails", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: null,
      error: {
        code: "08006",
      },
    });

    await expect(requireUser()).rejects.toThrow(
      "Account verification unavailable",
    );
  });
});
