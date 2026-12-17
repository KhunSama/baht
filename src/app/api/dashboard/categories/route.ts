
import { NextResponse } from "next/server";

import { requireUser } from "@/lib/auth/require-user";
import { listCategoriesForUser } from
  "@/features/categories/service";

export async function GET() {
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
      { status: 500 },
    );
  }
}
