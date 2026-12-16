
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    from: mocks.from,
    rpc: mocks.rpc,
  }),
}));

const categoryMocks = vi.hoisted(() => ({
  listCategoriesForUser: vi.fn(),
}));

vi.mock("@/features/categories/service", () => ({
  listCategoriesForUser: categoryMocks.listCategoriesForUser,
}));

import {
  createTransactionProposal,
  confirmTransactionProposal,
  cancelTransactionProposal,
} from "@/features/transactions/proposals";

const userId = "11111111-1111-4111-8111-111111111111";
const proposalId = "22222222-2222-4222-8222-222222222222";
const categoryId = "33333333-3333-4333-8333-333333333333";
const transactionId = "44444444-4444-4444-8444-444444444444";

const input = {
  userId,
  lineMessageId: "line-message-001",
  type: "expense" as const,
  amount: 85,
  description: "ซื้อกาแฟ",
  categoryId,
  transactionDate: "2026-12-15",
};

const proposal = {
  id: proposalId,
  user_id: userId,
  status: "pending_confirmation",
  type: "expense",
  amount: 85,
  currency: "THB",
  description: "ซื้อกาแฟ",
  category_id: categoryId,
  transaction_date: "2026-12-15",
  expires_at: "2026-12-16T12:00:00.000Z",
};

function mockInsertResult(
  row: unknown,
  error: unknown = null,
) {
  const single = vi.fn().mockResolvedValue({
    data: row,
    error,
  });
  const select = vi.fn().mockReturnValue({ single });
  const insert = vi.fn().mockReturnValue({ select });

  mocks.from.mockReturnValue({ insert });

  return { insert, select, single };
}

describe("transaction proposal service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    categoryMocks.listCategoriesForUser.mockResolvedValue([
      {
        id: categoryId,
        user_id: userId,
        name: "Food & Beverage",
        name_th: "อาหารและเครื่องดื่ม",
        type: "expense",
        icon: null,
        color: null,
        is_default: false,
      },
    ]);
  });

  it.each([
    0,
    -10,
    10.123,
    999_999_999_999.999,
    1_000_000_000_000,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("rejects invalid amount: %s", async (amount) => {
    await expect(
      createTransactionProposal({
        ...input,
        amount,
      }),
    ).rejects.toThrow();
  
    expect(mocks.from).not.toHaveBeenCalled();
  });
  
  it.each([
    0.01,
    85,
    120.5,
    999_999_999_999.99,
  ])("accepts valid amount: %s", async (amount) => {
    mockInsertResult({
      ...proposal,
      amount,
    });
  
    const result = await createTransactionProposal({
      ...input,
      amount,
    });
  
    expect(result.amount).toBe(amount);
  });
  
  it("creates a pending proposal", async () => {
    const { insert } = mockInsertResult(proposal);

    const result = await createTransactionProposal(input);

    expect(result.status).toBe("pending_confirmation");
    expect(result.amount).toBe(85);
    expect(result.user_id).toBe(userId);

    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: userId,
        line_message_id: input.lineMessageId,
        status: "pending_confirmation",
        source: "chat",
      }),
    );
  });

  it("returns the existing proposal for a duplicate message", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: proposal,
      error: null,
    });

    const eqMessage = vi.fn().mockReturnValue({
      maybeSingle,
    });

    const eqUser = vi.fn().mockReturnValue({
      eq: eqMessage,
    });

    const lookupSelect = vi.fn().mockReturnValue({
      eq: eqUser,
    });

    const insertSingle = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "23505" },
    });

    const insertSelect = vi.fn().mockReturnValue({
      single: insertSingle,
    });

    const insert = vi.fn().mockReturnValue({
      select: insertSelect,
    });

    mocks.from
      .mockReturnValueOnce({ insert })
      .mockReturnValueOnce({ select: lookupSelect });

    const result = await createTransactionProposal(input);

    expect(result.id).toBe(proposalId);
    expect(maybeSingle).toHaveBeenCalledOnce();
  });

  it("confirms a proposal through the database RPC", async () => {
    mocks.rpc.mockResolvedValue({
      data: [{
        outcome: "confirmed",
        new_transaction_id: transactionId,
      }],
      error: null,
    });

    const result = await confirmTransactionProposal(
      userId,
      proposalId,
    );

    expect(result.outcome).toBe("confirmed");
    expect(result.new_transaction_id).toBe(transactionId);

    expect(mocks.rpc).toHaveBeenCalledWith(
      "confirm_transaction_proposal",
      {
        p_user_id: userId,
        p_proposal_id: proposalId,
      },
    );
  });

  it.each([
    "already_confirmed",
    "expired",
    "not_confirmable",
    "not_found",
  ] as const)(
    "handles confirmation outcome: %s",
    async (outcome) => {
      mocks.rpc.mockResolvedValue({
        data: [{
          outcome,
          new_transaction_id:
            outcome === "already_confirmed"
              ? transactionId
              : null,
        }],
        error: null,
      });

      const result = await confirmTransactionProposal(
        userId,
        proposalId,
      );

      expect(result.outcome).toBe(outcome);
    },
  );

  it("rejects invalid proposal input", async () => {
    await expect(
      createTransactionProposal({
        ...input,
        amount: -10,
      }),
    ).rejects.toThrow();

    expect(mocks.from).not.toHaveBeenCalled();
  });

  
  it("accepts a category owned by the user", async () => {
    mockInsertResult(proposal);

    const result = await createTransactionProposal(input);

    expect(result.category_id).toBe(categoryId);
    expect(categoryMocks.listCategoriesForUser).toHaveBeenCalledWith(
      userId,
    );
  });

  it("accepts a global default category", async () => {
    categoryMocks.listCategoriesForUser.mockResolvedValue([
      {
        id: categoryId,
        user_id: null,
        name: "Food & Beverage",
        name_th: "อาหารและเครื่องดื่ม",
        type: "expense",
        icon: null,
        color: null,
        is_default: true,
      },
    ]);

    mockInsertResult(proposal);

    const result = await createTransactionProposal(input);

    expect(result.category_id).toBe(categoryId);
  });

  it("rejects another user's private category", async () => {
    categoryMocks.listCategoriesForUser.mockResolvedValue([
      {
        id: categoryId,
        user_id: "55555555-5555-4555-8555-555555555555",
        name: "Private Category",
        name_th: null,
        type: "expense",
        icon: null,
        color: null,
        is_default: false,
      },
    ]);

    await expect(
      createTransactionProposal(input),
    ).rejects.toThrow("Category is not available");

    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects a category with the wrong transaction type", async () => {
    categoryMocks.listCategoriesForUser.mockResolvedValue([
      {
        id: categoryId,
        user_id: userId,
        name: "Salary",
        name_th: "เงินเดือน",
        type: "income",
        icon: null,
        color: null,
        is_default: false,
      },
    ]);

    await expect(
      createTransactionProposal(input),
    ).rejects.toThrow("Category is not available");

    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects a category that does not exist", async () => {
    categoryMocks.listCategoriesForUser.mockResolvedValue([]);

    await expect(
      createTransactionProposal(input),
    ).rejects.toThrow("Category is not available");

    expect(mocks.from).not.toHaveBeenCalled();
  });

  it.each([
    "cancelled",
    "already_cancelled",
    "expired",
    "not_cancelable",
    "not_found",
  ] as const)(
    "handles cancellation outcome: %s",
    async (outcome) => {
      mocks.rpc.mockResolvedValue({
        data: [{ outcome }],
        error: null,
      });

      const result = await cancelTransactionProposal(
        userId,
        proposalId,
      );

      expect(result).toBe(outcome);

      expect(mocks.rpc).toHaveBeenCalledWith(
        "cancel_transaction_proposal",
        {
          p_user_id: userId,
          p_proposal_id: proposalId,
        },
      );
    },
  );

  it("rejects invalid cancellation IDs", async () => {
    await expect(
      cancelTransactionProposal("invalid", proposalId),
    ).rejects.toThrow();

    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
