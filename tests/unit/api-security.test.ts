import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getSession: vi.fn(),
  deleteSession: vi.fn(),
  consumeAuthRateLimit: vi.fn(),
  listCategoriesForUser: vi.fn(),
  getSupabaseAdmin: vi.fn(),
  processNextAiJob: vi.fn(),
  processNextLineDelivery: vi.fn(),
  runWorkers: vi.fn(),
}));

vi.mock("@/lib/auth/require-user", () => ({
  requireUser: mocks.requireUser,
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: mocks.getSession,
  deleteSession: mocks.deleteSession,
  createSession: vi.fn(),
}));

vi.mock("@/lib/auth/rate-limit", () => ({
  consumeAuthRateLimit: mocks.consumeAuthRateLimit,
}));

vi.mock("@/features/categories/service", () => ({
  listCategoriesForUser: mocks.listCategoriesForUser,
}));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: mocks.getSupabaseAdmin,
}));

vi.mock("@/features/ai/worker", () => ({
  processNextAiJob: mocks.processNextAiJob,
}));

vi.mock("@/features/line/delivery-worker", () => ({
  processNextLineDelivery: mocks.processNextLineDelivery,
}));

vi.mock("@/features/workers/run-workers", () => ({
  runWorkers: mocks.runWorkers,
}));

import { POST as lineAuthPost } from "@/app/api/auth/line/route";
import { GET as sessionGet } from "@/app/api/auth/session/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { GET as summaryGet } from "@/app/api/dashboard/summary/route";
import { GET as transactionsGet } from "@/app/api/dashboard/transactions/route";
import { GET as categoriesGet } from "@/app/api/dashboard/categories/route";
import { GET as trendsGet } from "@/app/api/dashboard/trends/route";
import { POST as workerPost } from "@/app/api/internal/ai-worker/route";

const ORIG_ENV = { ...process.env };

beforeEach(() => {
  vi.resetAllMocks();
  process.env = { ...ORIG_ENV };
});

afterEach(() => {
  process.env = { ...ORIG_ENV };
});

describe("API security controls", () => {
  describe("auth endpoints", () => {
    it("rejects /api/auth/line with mismatched Origin", async () => {
      const req = new NextRequest("https://baht.app/api/auth/line", {
        method: "POST",
        headers: { origin: "https://evil.example" },
        body: JSON.stringify({ idToken: "tok" }),
      });

      const res = await lineAuthPost(req);
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("returns 429 on /api/auth/line when rate limited", async () => {
      mocks.consumeAuthRateLimit.mockResolvedValue(false);

      const req = new NextRequest("https://baht.app/api/auth/line", {
        method: "POST",
        headers: {
          origin: "https://baht.app",
          "x-vercel-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ idToken: "tok" }),
      });

      const res = await lineAuthPost(req);
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("300");
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("returns 401 with no-store on /api/auth/session when unauthenticated", async () => {
      mocks.getSession.mockResolvedValue(null);

      const res = await sessionGet();
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("rejects /api/auth/logout with mismatched Origin", async () => {
      const req = new NextRequest("https://baht.app/api/auth/logout", {
        method: "POST",
        headers: { origin: "https://evil.example" },
      });

      const res = await logoutPost(req);
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(mocks.deleteSession).not.toHaveBeenCalled();
    });
  });

  describe("dashboard endpoints", () => {
    it("returns 401 across all dashboard routes when unauthenticated", async () => {
      mocks.requireUser.mockResolvedValue(null);

      const summaryRes = await summaryGet(
        new NextRequest("https://baht.app/api/dashboard/summary"),
      );
      const txRes = await transactionsGet(
        new NextRequest("https://baht.app/api/dashboard/transactions"),
      );
      const catRes = await categoriesGet();
      const trendsRes = await trendsGet();

      expect(summaryRes.status).toBe(401);
      expect(txRes.status).toBe(401);
      expect(catRes.status).toBe(401);
      expect(trendsRes.status).toBe(401);
    });

    it("rejects invalid month on /api/dashboard/summary and invalid limit on /api/dashboard/transactions", async () => {
      mocks.requireUser.mockResolvedValue({
        id: "11111111-1111-4111-8111-111111111111",
        lineUserId: "U1",
      });

      const badMonth = await summaryGet(
        new NextRequest("https://baht.app/api/dashboard/summary?month=2026-13"),
      );
      const badLimit = await transactionsGet(
        new NextRequest("https://baht.app/api/dashboard/transactions?limit=999"),
      );

      expect(badMonth.status).toBe(400);
      expect(badLimit.status).toBe(400);
    });
  });

  describe("internal ai-worker endpoint", () => {
    it("rejects requests without a valid 32+ char Bearer secret", async () => {
      process.env.AI_WORKER_SECRET = "short";

      const req = new NextRequest("https://baht.app/api/internal/ai-worker", {
        method: "POST",
        headers: { authorization: "Bearer short" },
      });

      const res = await workerPost(req);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("returns 503 when AI_WORKER_ENABLED is not true", async () => {
      process.env.AI_WORKER_SECRET = "a".repeat(32);
      process.env.AI_WORKER_ENABLED = "false";

      const req = new NextRequest("https://baht.app/api/internal/ai-worker", {
        method: "POST",
        headers: {
          authorization: `Bearer ${"a".repeat(32)}`,
          "x-baht-worker-mode": "run-all",
        },
      });

      const res = await workerPost(req);
      expect(res.status).toBe(503);
      expect(mocks.runWorkers).not.toHaveBeenCalled();
    });
  });
});
