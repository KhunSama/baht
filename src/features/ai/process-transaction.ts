
import "server-only";

import { extractTransaction } from "./extract-transaction";
import { categorizeTransaction } from "./categorize-transaction";
import { validateTransaction } from "./validate-transaction";
import { listCategoriesForUser } from "@/features/categories/service";

export async function processTransaction(
  userId: string,
  message: string,
) {
  // The caller must supply a trusted, authenticated user ID.
  // Never accept a user ID directly from the LINE message.

  // 1. Load categories available to the user.
  const categories = await listCategoriesForUser(userId);

  // 2. Extract transaction information.
  const extracted = await extractTransaction(message);

  // 3. Ignore non-transaction messages.
  if (extracted.type === "unknown") {
    return validateTransaction(extracted, []);
  }

  // 4. Ask Gemini to choose an authorized category.
  const categoryId = await categorizeTransaction(
    extracted.description,
    extracted.type,
    categories,
  );

  // 5. Resolve the selected category from trusted data.
  const selected = categories.find(
    (category) =>
      category.id === categoryId &&
      category.type === extracted.type,
  );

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
  );

  return result;
}
