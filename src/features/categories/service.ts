import "server-only";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const categoryRowSchema = z.object({
  id: z.uuid(),
  user_id: z.uuid().nullable(),
  name: z.string(),
  name_th: z.string().nullable(),
  type: z.enum(["income", "expense"]),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  is_default: z.boolean(),
});

export type Category = z.infer<typeof categoryRowSchema>;

/**
 * Categories a user may use: the global defaults plus their own.
 * Another user's private categories are never returned.
 */
export async function listCategoriesForUser(
  userId: string,
): Promise<Category[]> {
  z.uuid().parse(userId);

  const { data, error } = await getSupabaseAdmin()
    .from("categories")
    .select("id, user_id, name, name_th, type, icon, color, is_default")
    // userId is validated as a UUID above, so it is safe in this filter.
    .or(`user_id.is.null,user_id.eq.${userId}`)
    .order("type")
    .order("name");

  if (error) {
    // Log a safe code only; do not leak database internals to callers.
    console.error("listCategoriesForUser failed", error.code);
    throw new Error("Could not load categories.");
  }

  return z.array(categoryRowSchema).parse(data);
}
