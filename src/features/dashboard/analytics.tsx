
"use client";

import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type CategoryTotal = {
  categoryId: string;
  income: number;
  expenses: number;
};

type MonthlyTotal = {
  month: string;
  income: number;
  expenses: number;
};

type AnalyticsProps = {
  categories: CategoryTotal[];
  trends: MonthlyTotal[];
  categoryNames?: Record<string, string>;
};

const COLORS = [
  "#8B5CF6",
  "#A78BFA",
  "#C4B5FD",
  "#6D28D9",
  "#DDD6FE",
  "#7C3AED",
];

const money = new Intl.NumberFormat("th-TH", {
  style: "currency",
  currency: "THB",
  maximumFractionDigits: 0,
});

export default function Analytics({
  categories,
  trends,
  categoryNames = {},
}: AnalyticsProps) {
  const spending = useMemo(
    () =>
      categories
        .filter((category) => category.expenses > 0)
        .map((category) => ({
          name:
            categoryNames[category.categoryId] ??
            "Uncategorized",
          value: category.expenses,
        }))
        .sort((a, b) => b.value - a.value),
    [categories, categoryNames],
  );

  return (
    <section className="space-y-5">
      <h2 className="text-xl font-semibold">
        Spending analytics
      </h2>

      <div className="rounded-3xl border border-gray-500/15 bg-gray-500/5 p-5">
        <h3 className="font-semibold">
          Spending by category
        </h3>

        {spending.length === 0 ? (
          <p className="py-12 text-center text-sm text-gray-500">
            ยังไม่มีข้อมูลรายจ่าย
          </p>
        ) : (
          <>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={spending}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={65}
                    outerRadius={95}
                    paddingAngle={3}
                  >
                    {spending.map((entry, index) => (
                      <Cell
                        key={`${entry.name}-${index}`}
                        fill={COLORS[index % COLORS.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(value) =>
                      money.format(Number(value ?? 0))
                    }
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>

            <div className="space-y-3">
              {spending.map((category, index) => (
                <div
                  key={`${category.name}-${index}`}
                  className="flex items-center justify-between gap-3 text-sm"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{
                        backgroundColor:
                          COLORS[index % COLORS.length],
                      }}
                    />
                    <span>{category.name}</span>
                  </div>
                  <span className="font-medium">
                    {money.format(category.value)}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="rounded-3xl border border-gray-500/15 bg-gray-500/5 p-5">
        <h3 className="font-semibold">
          Income vs. expenses
        </h3>

        {trends.length === 0 ? (
          <p className="py-12 text-center text-sm text-gray-500">
            ยังไม่มีข้อมูลรายเดือน
          </p>
        ) : (
          <div className="mt-5 h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={trends}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  opacity={0.15}
                />
                <XAxis
                  dataKey="month"
                  tick={{ fontSize: 11 }}
                />
                <YAxis
                  tick={{ fontSize: 11 }}
                  width={45}
                />
                <Tooltip
                  formatter={(value) =>
                    money.format(Number(value ?? 0))
                  }
                />
                <Bar
                  dataKey="income"
                  fill="#10B981"
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  dataKey="expenses"
                  fill="#8B5CF6"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}
