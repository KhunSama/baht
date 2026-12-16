import { z } from "zod";

const postbackSchema = z.object({
  action: z.enum(["confirm", "edit", "cancel"]),
  proposal: z.uuid(),
});

export type TransactionPostback = z.infer<
  typeof postbackSchema
>;

export function parseTransactionPostback(
  raw: string,
): TransactionPostback | null {
  if (raw.length > 256) return null;

  const params = new URLSearchParams(raw);

  if (
    [...params.keys()].length !== 2 ||
    params.getAll("action").length !== 1 ||
    params.getAll("proposal").length !== 1
  ) {
    return null;
  }

  const result = postbackSchema.safeParse({
    action: params.get("action"),
    proposal: params.get("proposal"),
  });

  return result.success ? result.data : null;
}
