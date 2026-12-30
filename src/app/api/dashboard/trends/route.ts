
import { NextResponse } from "next/server";

import { requireUser } from "@/lib/auth/require-user";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { consumeDashboardRateLimit } from "@/lib/dashboard/rate-limit";

export async function GET() {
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
      "trends",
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

  const now = new Date();

  const bangkokParts = new Intl.DateTimeFormat(
    "en-US",
    {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "numeric",
    },
  ).formatToParts(now);

  const year = Number(
    bangkokParts.find((p) => p.type === "year")?.value,
  );

  const month = Number(
    bangkokParts.find((p) => p.type === "month")?.value,
  );

  const months = Array.from({ length: 6 }, (_, i) => {
    const date = new Date(
      Date.UTC(year, month - 1 - (5 - i), 1),
    );

    return date.toISOString().slice(0, 7);
  });

  const start = `${months[0]}-01`;

  const end = new Date(
    Date.UTC(year, month, 1),
  ).toISOString().slice(0, 10);

  const { data, error } = await getSupabaseAdmin()
    .from("transactions")
    .select("type, amount, transaction_date")
    .eq("user_id", user.id)
    .gte("transaction_date", start)
    .lt("transaction_date", end);

  if (error) {
    console.error("dashboard trends failed", error.code);

    return NextResponse.json(
      { error: "Could not load trends" },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const totals = new Map(
    months.map((month) => [
      month,
      { income: 0, expenses: 0 },
    ]),
  );

  for (const row of data ?? []) {
    const key = row.transaction_date.slice(0, 7);
    const entry = totals.get(key);

    if (!entry) continue;

    const satang = Math.round(Number(row.amount) * 100);

    if (row.type === "income") {
      entry.income += satang;
    } else if (row.type === "expense") {
      entry.expenses += satang;
    }
  }

  return NextResponse.json(
    {
      trends: months.map((month) => ({
        month,
        income: (totals.get(month)?.income ?? 0) / 100,
        expenses: (totals.get(month)?.expenses ?? 0) / 100,
      })),
    },
    {
      headers: {
        "Cache-Control": "private, no-store",
      },
    },
  );
}
