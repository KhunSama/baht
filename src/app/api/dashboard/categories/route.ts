
import { NextResponse } from "next/server";

import { requireUser } from "@/lib/auth/require-user";
import {
  listCategoriesForUser,
} from "@/features/categories/service";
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
      "categories",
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

  try {
    const categories = await listCategoriesForUser(user.id);

    return NextResponse.json(
      {
        categories: categories.map((category) => ({
          id: category.id,
          name: category.name_th ?? category.name,
          type: category.type,
        })),
      },
      {
        headers: {
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch {
    return NextResponse.json(
      { error: "Could not load categories" },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
