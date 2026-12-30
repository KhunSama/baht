
import { NextRequest, NextResponse } from "next/server";

import { requireUser } from "@/lib/auth/require-user";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { consumeDashboardRateLimit } from "@/lib/dashboard/rate-limit";

export async function GET(request: NextRequest) {
  let user;

  try {
    user = await requireUser();
  } catch {
    return NextResponse.json(
      { error: "Service unavailable" },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  try {
    const allowed = await consumeDashboardRateLimit(
      user.id,
      "summary",
    );

    if (!allowed) {
      return NextResponse.json(
        { error: "Too many requests" },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": "60",
          },
        },
      );
    }
  } catch {
    return NextResponse.json(
      { error: "Service unavailable" },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const month =
    request.nextUrl.searchParams.get("month") ??
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "2-digit",
    }).format(new Date());

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return NextResponse.json(
      { error: "Invalid month" },
      {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const [year, monthNumber] = month.split("-").map(Number);

  const start = `${month}-01`;

  const end = new Date(
    Date.UTC(year, monthNumber, 1),
  ).toISOString().slice(0, 10);

  const { data, error } = await getSupabaseAdmin()
    .from("transactions")
    .select("type, amount, category_id")
    .eq("user_id", user.id)
    .gte("transaction_date", start)
    .lt("transaction_date", end);

  if (error) {
    console.error("dashboard summary failed", error.code);

    return NextResponse.json(
      { error: "Could not load summary" },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  let incomeSatang = 0;
  let expenseSatang = 0;

  const categories = new Map<
    string,
    { income: number; expense: number }
  >();

  for (const row of data ?? []) {
    const satang = Math.round(Number(row.amount) * 100);

    if (row.type === "income") {
      incomeSatang += satang;
    } else if (row.type === "expense") {
      expenseSatang += satang;
    }

    const key = row.category_id ?? "uncategorized";

    const entry = categories.get(key) ?? {
      income: 0,
      expense: 0,
    };

    if (row.type === "income") {
      entry.income += satang;
    } else if (row.type === "expense") {
      entry.expense += satang;
    }

    categories.set(key, entry);
  }

  return NextResponse.json(
    {
      month,
      currency: "THB",
      income: incomeSatang / 100,
      expenses: expenseSatang / 100,
      net: (incomeSatang - expenseSatang) / 100,
      categories: Array.from(
        categories,
        ([categoryId, totals]) => ({
          categoryId,
          income: totals.income / 100,
          expenses: totals.expense / 100,
        }),
      ),
    },
    {
      headers: {
        "Cache-Control": "private, no-store",
      },
    },
  );
}
