
import { z } from "zod";

export const categorySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  name_th: z.string().nullable().optional(),
  type: z.enum(["income", "expense"]),
});

export type Category = z.infer<typeof categorySchema>;

const extractedSchema = z.object({
  type: z.enum(["income", "expense", "unknown"]),
  amount: z.number().finite().positive().nullable(),
  currency: z.literal("THB"),
  description: z.string(),
  category: z.string(),
  date_text: z.string(),
  needs_clarification: z.boolean(),
});

type Extracted = z.infer<typeof extractedSchema>;

function bangkokToday(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function resolveDate(text: string, now: Date) {
  const today = bangkokToday(now);
  const value = text.trim().toLowerCase();

  if (!value || ["วันนี้", "today"].includes(value)) {
    return { date: today, unresolved: false };
  }

  if (["เมื่อวาน", "yesterday"].includes(value)) {
    return { date: shiftDate(today, -1), unresolved: false };
  }

  if (["พรุ่งนี้", "tomorrow"].includes(value)) {
    return { date: shiftDate(today, 1), unresolved: false };
  }

  return { date: null, unresolved: true };
}

export function validateTransaction(
  input: Extracted,
  categories: Category[],
  now = new Date(),
) {
  const data = extractedSchema.parse(input);
  const issues: string[] = [];

  if (data.type === "unknown") {
    return {
      status: "not_transaction" as const,
      issues: ["Not a financial transaction"],
    };
  }

  if (data.amount === null) {
    issues.push("Missing amount");
  } else if (
    Math.round(data.amount * 100) !== data.amount * 100
  ) {
    issues.push("Amount exceeds two decimal places");
  }

  if (!data.description.trim()) {
    issues.push("Missing description");
  }

  const normalize = (value: string) =>
  value.trim().normalize("NFKC").toLowerCase();

  const suggested = normalize(data.category);

  const category = categories.find(
  (c) =>
      c.type === data.type &&
      (
      normalize(c.name) === suggested ||
      (c.name_th !== null &&
          c.name_th !== undefined &&
          normalize(c.name_th) === suggested)
      ),
  );

  if (!category) {
  issues.push("Category requires confirmation");
  }
  
  const resolved = resolveDate(data.date_text, now);
  
  if (resolved.unresolved) {
  issues.push("Date requires clarification");
  }
  
  if (data.needs_clarification && issues.length === 0) {
  issues.push("AI requested clarification");
  }
  
  return {
  status: issues.length
      ? ("needs_clarification" as const)
      : ("ready_for_confirmation" as const),
  amount: data.amount,
  type: data.type,
  currency: data.currency,
  description: data.description.trim(),
  categoryId: category?.id ?? null,
  date: resolved.date,
  issues,
  };
}
