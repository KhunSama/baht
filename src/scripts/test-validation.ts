
import { validateTransaction } from "../features/ai/validate-transaction";

const categories = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Food & Beverage",
    type: "expense" as const,
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Salary",
    type: "income" as const,
  },
];

const samples = [
  {
    type: "expense" as const,
    amount: 85,
    currency: "THB" as const,
    description: "ซื้อกาแฟ",
    category: "Food & Beverage",
    date_text: "เมื่อวาน",
    needs_clarification: false,
  },
  {
    type: "income" as const,
    amount: 25000,
    currency: "THB" as const,
    description: "ได้เงินเดือน",
    category: "Salary",
    date_text: "",
    needs_clarification: false,
  },
  {
    type: "expense" as const,
    amount: null,
    currency: "THB" as const,
    description: "ซื้อของไป",
    category: "Shopping",
    date_text: "",
    needs_clarification: true,
  },
];

for (const sample of samples) {
  console.log(
    JSON.stringify(
      validateTransaction(
        sample,
        categories,
        new Date("2026-12-16T06:00:00Z"),
      ),
      null,
      2,
    ),
  );
}