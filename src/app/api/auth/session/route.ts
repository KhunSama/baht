
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getSupabaseAdmin } from "@/lib/supabase/server";

export async function GET() {
  const session = await getSession();

  if (!session) {
    return NextResponse.json(
      { authenticated: false },
      { status: 401 },
    );
  }

  const { data: user, error } = await getSupabaseAdmin()
    .from("users")
    .select("id, line_user_id, is_active")
    .eq("id", session.userId)
    .eq("line_user_id", session.lineUserId)
    .maybeSingle();

  if (error) {
    return NextResponse.json(
      { error: "Session check unavailable" },
      { status: 503 },
    );
  }

  const allowed = new Set(
    (process.env.LINE_ALLOWED_USER_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );

  if (
    !user?.is_active ||
    !allowed.has(user.line_user_id)
  ) {
    return NextResponse.json(
      { authenticated: false },
      { status: 401 },
    );
  }

  return NextResponse.json({
    authenticated: true,
  });
}
