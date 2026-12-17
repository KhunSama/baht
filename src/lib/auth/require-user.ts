
import "server-only";

import { getSession } from "./session";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { parseAllowedUserIds } from "@/features/line/allowlist";

export type AuthenticatedUser = {
  id: string;
  lineUserId: string;
};

export async function requireUser():
  Promise<AuthenticatedUser | null> {
  const session = await getSession();

  if (!session) return null;

  const allowed = parseAllowedUserIds(
    process.env.LINE_ALLOWED_USER_IDS,
  );

  if (!allowed.has(session.lineUserId)) {
    return null;
  }

  const { data, error } = await getSupabaseAdmin()
    .from("users")
    .select("id, line_user_id, is_active")
    .eq("id", session.userId)
    .eq("line_user_id", session.lineUserId)
    .maybeSingle();

  if (error) {
    console.error("requireUser failed", error.code);
    throw new Error("Account verification unavailable");
  }

  if (!data || !data.is_active) {
    return null;
  }

  return {
    id: data.id,
    lineUserId: data.line_user_id,
  };
}
