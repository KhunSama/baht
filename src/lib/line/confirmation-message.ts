import type { LineMessage } from "@/lib/line/client";

type ConfirmationInput = {
  proposalId: string;
  type: "income" | "expense";
  amount: number;
  currency: string;
  description: string;
  categoryName: string | null;
  transactionDate: string;
};

export function buildConfirmationMessage(
  input: ConfirmationInput,
): LineMessage {
  const amount = new Intl.NumberFormat("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(input.amount);

  const label = input.type === "expense" ? "รายจ่าย" : "รายรับ";

  const text = [
    "💜 ตรวจสอบรายการของคุณ",
    "",
    `${label}: ฿${amount}`,
    `📝 ${input.description.slice(0, 45)}`,
    `📂 ${(input.categoryName ?? "ไม่ระบุหมวดหมู่").slice(0, 35)}`,
    `📅 ${input.transactionDate}`,
    "",
    "ยืนยันรายการ?",
  ]
    .join("\n")
    .slice(0, 160);

  return {
    type: "template",
    altText: "Baht: กรุณายืนยันรายการทางการเงิน",
    template: {
      type: "buttons",
      text,
      actions: [
        {
          type: "postback",
          label: "✅ Confirm",
          data: `action=confirm&proposal=${input.proposalId}`,
          displayText: "ยืนยันรายการ",
        },
        {
          type: "postback",
          label: "✏️ Edit",
          data: `action=edit&proposal=${input.proposalId}`,
          displayText: "แก้ไขรายการ",
        },
        {
          type: "postback",
          label: "❌ Cancel",
          data: `action=cancel&proposal=${input.proposalId}`,
          displayText: "ยกเลิกรายการ",
        },
      ],
    },
  };
}
