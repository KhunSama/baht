
"use client";

import { useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarDays,
  RefreshCw,
  Wallet,
} from "lucide-react";

import Analytics from "./analytics";

type CategoryTotal = {
  categoryId: string;
  income: number;
  expenses: number;
};

type Summary = {
  month: string;
  currency: string;
  income: number;
  expenses: number;
  net: number;
  categories: CategoryTotal[];
};

type Transaction = {
  id: string;
  type: "income" | "expense";
  amount: number;
  currency: string;
  description: string | null;
  transaction_date: string;
  category_id: string | null;
  created_at: string;
};

type MonthlyTrend = {
  month: string;
  income: number;
  expenses: number;
};

type CategoryName = {
  id: string;
  name: string;
};

function currentMonth(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find(
    (part) => part.type === "year",
  )?.value;

  const month = parts.find(
    (part) => part.type === "month",
  )?.value;

  return `${year}-${month}`;
}

const money = new Intl.NumberFormat("th-TH", {
  style: "currency",
  currency: "THB",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export default function DashboardView() {
  const [month, setMonth] = useState(currentMonth);

  const [summary, setSummary] =
    useState<Summary | null>(null);

  const [transactions, setTransactions] =
    useState<Transaction[]>([]);

  const [trends, setTrends] =
    useState<MonthlyTrend[]>([]);

  const [categoryNames, setCategoryNames] =
    useState<Record<string, string>>({});

  const [loading, setLoading] = useState(true);

  const [error, setError] =
    useState<string | null>(null);

  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    async function loadDashboard() {
      setLoading(true);
      setError(null);

      try {
        const [
          summaryResponse,
          transactionsResponse,
          trendsResponse,
          categoriesResponse,
        ] = await Promise.all([
          fetch(
            `/api/dashboard/summary?month=${encodeURIComponent(month)}`,
            {
              credentials: "same-origin",
              cache: "no-store",
              signal: controller.signal,
            },
          ),

          fetch(
            "/api/dashboard/transactions?limit=20",
            {
              credentials: "same-origin",
              cache: "no-store",
              signal: controller.signal,
            },
          ),

          fetch("/api/dashboard/trends", {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          }),

          fetch("/api/dashboard/categories", {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          }),
        ]);

        if (
          !summaryResponse.ok ||
          !transactionsResponse.ok ||
          !trendsResponse.ok ||
          !categoriesResponse.ok
        ) {
          throw new Error(
            "Could not load dashboard data",
          );
        }

        const [
          summaryData,
          transactionData,
          trendsData,
          categoriesData,
        ] = await Promise.all([
          summaryResponse.json(),
          transactionsResponse.json(),
          trendsResponse.json(),
          categoriesResponse.json(),
        ]);

        if (controller.signal.aborted) return;

        setSummary(summaryData);

        setTransactions(
          transactionData.transactions ?? [],
        );

        setTrends(
          trendsData.trends ?? [],
        );

        const names = Object.fromEntries(
          (
            categoriesData.categories as CategoryName[] ??
            []
          ).map((category) => [
            category.id,
            category.name,
          ]),
        );

        setCategoryNames(names);
      } catch {
        if (!controller.signal.aborted) {
          setError(
            "ไม่สามารถโหลดข้อมูลได้ กรุณาลองใหม่อีกครั้ง",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadDashboard();

    return () => {
      controller.abort();
    };
  }, [month, refreshKey]);

  const monthlyTransactions = transactions.filter(
    (transaction) =>
      transaction.transaction_date.startsWith(month),
  );

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-3xl space-y-6 px-5 py-8">
        {/* Header */}
        <header className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-purple-500">
              BAHT FINANCE
            </p>

            <h1 className="mt-1 text-3xl font-bold">
              Your finances 💜
            </h1>

            <p className="mt-1 text-sm text-gray-500">
              ภาพรวมการเงินของคุณ
            </p>
          </div>

          <div className="rounded-2xl bg-purple-500/10 p-3">
            <Wallet className="h-7 w-7 text-purple-500" />
          </div>
        </header>

        {/* Month selector and refresh */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-purple-500" />

            <input
              type="month"
              value={month}
              onChange={(event) =>
                setMonth(event.target.value)
              }
              className="rounded-xl border border-gray-500/20 bg-transparent px-3 py-2 text-sm"
              aria-label="Select month"
            />
          </div>

          <button
            type="button"
            onClick={() =>
              setRefreshKey((value) => value + 1)
            }
            className="rounded-xl border border-gray-500/20 p-2.5 transition hover:bg-purple-500/10"
            aria-label="Refresh dashboard"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>

        {/* Loading */}
        {loading ? (
          <div
            role="status"
            className="py-16 text-center text-gray-500"
          >
            กำลังโหลดข้อมูลการเงิน...
          </div>
        ) : error ? (
          /* Error */
          <div
            role="alert"
            className="rounded-2xl border border-red-500/20 p-5 text-red-500"
          >
            <p>{error}</p>

            <button
              type="button"
              onClick={() =>
                setRefreshKey((value) => value + 1)
              }
              className="mt-3 rounded-lg bg-red-500/10 px-4 py-2 text-sm"
            >
              ลองอีกครั้ง
            </button>
          </div>
        ) : summary ? (
          <>
            {/* Net cash flow */}
            <section className="rounded-3xl border border-purple-500/15 bg-purple-500/10 p-6">
              <p className="text-sm text-gray-500">
                Net cash flow
              </p>

              <h2 className="mt-2 text-4xl font-bold tracking-tight">
                {money.format(summary.net)}
              </h2>

              <p className="mt-2 text-xs text-gray-500">
                รายรับหักรายจ่ายประจำเดือน
              </p>
            </section>

            {/* Income and expenses */}
            <section className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl border border-gray-500/15 bg-gray-500/5 p-4">
                <ArrowDownLeft className="mb-3 h-5 w-5 text-emerald-500" />

                <p className="text-sm text-gray-500">
                  Income
                </p>

                <p className="mt-1 text-xl font-bold">
                  {money.format(summary.income)}
                </p>
              </div>

              <div className="rounded-2xl border border-gray-500/15 bg-gray-500/5 p-4">
                <ArrowUpRight className="mb-3 h-5 w-5 text-rose-500" />

                <p className="text-sm text-gray-500">
                  Expenses
                </p>

                <p className="mt-1 text-xl font-bold">
                  {money.format(summary.expenses)}
                </p>
              </div>
            </section>

            {/* Financial analytics */}
            <Analytics
              categories={summary.categories}
              trends={trends}
              categoryNames={categoryNames}
            />

            {/* Recent transactions */}
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">
                  Recent transactions
                </h2>

                <span className="text-xs text-gray-500">
                  {month}
                </span>
              </div>

              {monthlyTransactions.length === 0 ? (
                <div className="rounded-2xl border border-gray-500/15 p-8 text-center text-sm text-gray-500">
                  ยังไม่มีรายการในเดือนนี้
                </div>
              ) : (
                <div className="space-y-2">
                  {monthlyTransactions.map(
                    (transaction) => (
                      <div
                        key={transaction.id}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-gray-500/15 bg-gray-500/5 p-4"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="rounded-xl bg-purple-500/10 p-3">
                            {transaction.type ===
                            "income" ? (
                              <ArrowDownLeft className="h-5 w-5 text-emerald-500" />
                            ) : (
                              <ArrowUpRight className="h-5 w-5 text-rose-500" />
                            )}
                          </div>

                          <div className="min-w-0">
                            <p className="truncate font-medium">
                              {transaction.description ??
                                "Transaction"}
                            </p>

                            <p className="text-xs text-gray-500">
                              {transaction.transaction_date}
                            </p>
                          </div>
                        </div>

                        <p
                          className={`shrink-0 font-semibold ${
                            transaction.type === "income"
                              ? "text-emerald-500"
                              : "text-rose-500"
                          }`}
                        >
                          {transaction.type === "income"
                            ? "+"
                            : "-"}
                          {money.format(
                            transaction.amount,
                          )}
                        </p>
                      </div>
                    ),
                  )}
                </div>
              )}
            </section>

            {/* Footer */}
            <footer className="border-t border-gray-500/10 pt-6 text-center">
              <p className="text-xs text-gray-500">
                Baht 💜 — Your personal finance companion
              </p>
            </footer>
          </>
        ) : null}
      </div>
    </main>
  );
}
