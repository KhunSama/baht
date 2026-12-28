import { describe, expect, it } from "vitest";
import { validateTransaction } from "@/features/ai/validate-transaction";

const categories = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Food",
    type: "expense" as const,
  },
];
const now = new Date("2026-12-17T03:00:00Z");
const check = (over: { amount?: number; date?: string | null }) =>
  validateTransaction(
    {
      type: "expense",
      amount: 85,
      currency: "THB",
      description: "coffee",
      category: "Food",
      date: "2026-12-17",
      needs_clarification: false,
      ...over,
    },
    categories,
    now,
  ).status;

describe("validateTransaction", () => {
  it.each([
    0.01,
    0.02,
    0.10,
    0.29,
    0.99,
    1.00,
    1.01,
    10.50,
    85.00,
    99.99,
    100.01,
    499.99,
    999.99,
    1000.00,
  ])("accepts valid two-decimal amount %s", (amount) => {
    expect(check({ amount })).toBe("ready_for_confirmation");
  });

  it("rejects three decimals", () => {
    expect(check({ amount: 1.005 })).toBe("needs_clarification");
  });

  it("accepts a recent date and rejects bad ones", () => {
    expect(check({ date: "2026-12-12" })).toBe("ready_for_confirmation");
    for (const date of [null, "2026-02-30", "2569-12-12", "2027-01-30"]) {
      expect(check({ date })).toBe("needs_clarification");
    }
  });
});

describe("description", () => {
  it.each([
    ["ค่าข้าว 60 บาท", "ค่าข้าว"],
    ["Paid 450 THB for groceries", "Paid for groceries"],
    ["กาแฟ ฿85", "กาแฟ"],
    ["7-Eleven snacks", "7-Eleven snacks"],
  ])("removes the price from %s", (description, expected) => {
    const result = validateTransaction(
      {
        type: "expense",
        amount: 120,
        currency: "THB",
        description,
        category: "Food",
        date: "2026-12-17",
        needs_clarification: false,
      },
      categories,
      now,
    );
    expect(result).toMatchObject({ description: expected });
  });
});
