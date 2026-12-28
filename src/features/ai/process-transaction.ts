
import "server-only";

import { extractTransaction } from "./extract-transaction";
import { categorizeTransaction } from "./categorize-transaction";
import { validateTransaction } from "./validate-transaction";
import { listCategoriesForUser } from "@/features/categories/service";

export async function processTransaction(
  userId: string,
  message: string,
  sentAt: Date = new Date(),
) {
  // The caller must supply a trusted authenticated user ID.
  // Never accept a user ID directly from the LINE message.

  // 1. Load categories available to the user.
  const categories = await listCategoriesForUser(userId);

  // 2. Extract transaction information.
  const extracted = await extractTransaction(
    userId,
    message,
    sentAt,
  );

  // 3. Ignore non-transaction messages.
  if (extracted.type === "unknown") {
    return validateTransaction(extracted, [], sentAt);
  }

  // 4. Ask Gemini to choose an authorized category.
  const categoryId = await categorizeTransaction(
    userId,
    `${extracted.description} (category hint: ${extracted.category})`,
    extracted.type,
    categories,
  );

  // 5. Resolve the selected category from trusted data.
  // Fall back to "Other" so a transaction is not lost over its category.
  const sameType = categories.filter(
    (category) => category.type === extracted.type,
  );

  const selected =
    sameType.find((category) => category.id === categoryId) ??
    sameType.find((category) => category.name === "Other");

  // 6. Validate the transaction using the existing validator.
  const result = validateTransaction(
    {
      ...extracted,
      category: selected?.name ?? "",
    },
    categories.map((category) => ({
      id: category.id,
      name: category.name,
      name_th: category.name_th,
      type: category.type,
    })),
    sentAt,
  );

  return result;
}
