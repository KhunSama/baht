
import { NextRequest, NextResponse } from "next/server";

import { requireUser } from "@/lib/auth/require-user";
import { getSupabaseAdmin } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  let user;

  try {
    user = await requireUser();
  } catch {
    return NextResponse.json(
      { error: "Service unavailable" },
      { status: 503 },
    );
  }

  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 },
    );
  }

  const limitParam =
    request.nextUrl.searchParams.get("limit");

  const limit = limitParam === null
    ? 20
    : Number(limitParam);

  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    return NextResponse.json(
      { error: "Invalid limit" },
      { status: 400 },
    );
  }

  const { data, error } = await getSupabaseAdmin()
    .from("transactions")
    .select(
      "id, type, amount, currency, description, transaction_date, category_id, created_at",
    )
    .eq("user_id", user.id)
    .order("transaction_date", {
      ascending: false,
    })
    .order("created_at", {
      ascending: false,
    })
    .limit(limit);

  if (error) {
    console.error("dashboard transactions failed", error.code);

    return NextResponse.json(
      { error: "Could not load transactions" },
      { status: 500 },
    );
  }

  return NextResponse.json(
    { transactions: data ?? [] },
    {
      headers: {
        "Cache-Control": "private, no-store",
      },
    },
  );
}
