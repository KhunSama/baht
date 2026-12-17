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
  date: z.string().nullable(),
  needs_clarification: z.boolean(),
});

type Extracted = z.infer<typeof extractedSchema>;

export function bangkokToday(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Accept a real calendar date from the last year up to tomorrow. */
function checkDate(value: string | null, now: Date): string | null {
  if (!value || !z.iso.date().safeParse(value).success) return null;
  const today = Date.parse(bangkokToday(now));
  const days = (Date.parse(value) - today) / 86_400_000;
  return days >= -366 && days <= 1 ? value : null;
}

/** The amount has its own field, so drop "120 บาท" and the like. */
function withoutPrice(description: string): string {
  return description
    .replace(/฿\s*\d[\d,]*(\.\d+)?/g, " ")
    .replace(/\d[\d,]*(\.\d+)?\s*(บาท|฿|(baht|thb)\b)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function validateTransaction(
  input: Extracted,
  categories: Category[],
  now = new Date(),
) {
  const data = extractedSchema.parse(input);
  const description = withoutPrice(data.description);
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
    Math.abs(data.amount * 100 - Math.round(data.amount * 100)) > 1e-6
  ) {
    issues.push("Amount exceeds two decimal places");
  }

  if (!description) {
    issues.push("Missing description");
  }

  const normalize = (value: string) =>
    value.trim().normalize("NFKC").toLowerCase();

  const suggested = normalize(data.category);

  const category = categories.find(
    (c) =>
      c.type === data.type &&
      (normalize(c.name) === suggested ||
        (c.name_th !== null &&
          c.name_th !== undefined &&
          normalize(c.name_th) === suggested)),
  );

  if (!category) {
    issues.push("Category requires confirmation");
  }

  const date = checkDate(data.date, now);

  if (date === null) {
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
    description,
    categoryId: category?.id ?? null,
    date,
    issues,
  };
}
