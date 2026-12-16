
import "server-only";

import { listCategoriesForUser } from "@/features/categories/service";
import {
  validateTransaction,
} from "@/features/ai/validate-transaction";

type ExtractedInput = Parameters<typeof validateTransaction>[0];

/**
 * Validates an extracted transaction against the categories
 * available to the specified user.
 *
 * IMPORTANT: userId must come from a trusted, authenticated
 * server-side identity, never directly from Gemini output.
 */
export async function validateTransactionForUser(
  userId: string,
  extracted: ExtractedInput,
) {
  const categories = await listCategoriesForUser(userId);

  const availableCategories = categories.map((category) => ({
    id: category.id,
    name: category.name,
    name_th: category.name_th,
    type: category.type,
  }));

  return validateTransaction(extracted, availableCategories);
}
