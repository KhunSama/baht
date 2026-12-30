
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getSession: vi.fn(),
  deleteSession: vi.fn(),
  consumeAuthRateLimit: vi.fn(),
  consumeDashboardRateLimit: vi.fn(),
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

vi.mock("@/lib/dashboard/rate-limit", () => ({
  consumeDashboardRateLimit: mocks.consumeDashboardRateLimit,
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
const WORKER_SECRET = "a".repeat(32);

const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  lineUserId: "U1",
};

function workerRequest(
  secret?: string,
  mode?: string,
): NextRequest {
  const headers = new Headers();

  if (secret !== undefined) {
    headers.set("authorization", `Bearer ${secret}`);
  }

  if (mode !== undefined) {
    headers.set("x-baht-worker-mode", mode);
  }

  return new NextRequest(
    "https://baht.app/api/internal/ai-worker",
    {
      method: "POST",
      headers,
    },
  );
}

function mockSupabaseQuery(data: unknown[] = []) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    gte: vi.fn(),
    lt: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };

  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.gte.mockReturnValue(query);
  query.lt.mockReturnValue(query);
  query.order.mockReturnValue(query);
  query.limit.mockResolvedValue({
    data,
    error: null,
  });

  query.lt.mockResolvedValue({
    data,
    error: null,
  });

  mocks.getSupabaseAdmin.mockReturnValue({
    from: vi.fn().mockReturnValue(query),
  });

  return query;
}

beforeEach(() => {
  vi.resetAllMocks();
  process.env = { ...ORIG_ENV };

  mocks.requireUser.mockResolvedValue(USER);
  mocks.consumeDashboardRateLimit.mockResolvedValue(true);
  mocks.listCategoriesForUser.mockResolvedValue([]);

  mockSupabaseQuery([]);

  mocks.processNextAiJob.mockResolvedValue({
    status: "no_jobs",
  });

  mocks.processNextLineDelivery.mockResolvedValue({
    status: "no_jobs",
  });

  mocks.runWorkers.mockResolvedValue({
    processed: 0,
  });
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

      expect(mocks.consumeDashboardRateLimit).not.toHaveBeenCalled();
    });

    it("rejects invalid month and transaction limit", async () => {
      const badMonth = await summaryGet(
        new NextRequest(
          "https://baht.app/api/dashboard/summary?month=2026-13",
        ),
      );

      const badLimit = await transactionsGet(
        new NextRequest(
          "https://baht.app/api/dashboard/transactions?limit=999",
        ),
      );

      expect(badMonth.status).toBe(400);
      expect(badLimit.status).toBe(400);
    });

    it("returns 429 when dashboard rate limit is exhausted", async () => {
      mocks.consumeDashboardRateLimit.mockResolvedValue(false);

      const res = await summaryGet(
        new NextRequest(
          "https://baht.app/api/dashboard/summary",
        ),
      );

      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("60");
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("uses separate rate-limit buckets for dashboard endpoints", async () => {
      const query = mockSupabaseQuery([]);

      const categoriesRes = await categoriesGet();
      const trendsRes = await trendsGet();

      expect(categoriesRes.status).toBe(200);
      expect(trendsRes.status).toBe(200);

      expect(mocks.consumeDashboardRateLimit).toHaveBeenNthCalledWith(
        1,
        USER.id,
        "categories",
      );

      expect(mocks.consumeDashboardRateLimit).toHaveBeenNthCalledWith(
        2,
        USER.id,
        "trends",
      );

      expect(query.gte).toHaveBeenCalled();
      expect(query.lt).toHaveBeenCalled();
    });
  });

  describe("internal ai-worker endpoint", () => {
    beforeEach(() => {
      process.env.AI_WORKER_SECRET = WORKER_SECRET;
      process.env.AI_WORKER_ENABLED = "true";
    });

    it("rejects requests when the worker secret is missing", async () => {
      delete process.env.AI_WORKER_SECRET;

      const res = await workerPost(workerRequest());

      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(mocks.runWorkers).not.toHaveBeenCalled();
      expect(mocks.processNextAiJob).not.toHaveBeenCalled();
      expect(mocks.processNextLineDelivery).not.toHaveBeenCalled();
    });

    it("rejects secrets shorter than 32 characters", async () => {
      process.env.AI_WORKER_SECRET = "short";

      const res = await workerPost(workerRequest("short"));

      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("rejects an incorrect Bearer token", async () => {
      const res = await workerPost(
        workerRequest("b".repeat(32), "run-all"),
      );

      expect(res.status).toBe(401);
      expect(mocks.runWorkers).not.toHaveBeenCalled();
    });

    it("rejects requests without a Bearer authorization scheme", async () => {
      const req = new NextRequest(
        "https://baht.app/api/internal/ai-worker",
        {
          method: "POST",
          headers: {
            authorization: WORKER_SECRET,
            "x-baht-worker-mode": "run-all",
          },
        },
      );

      const res = await workerPost(req);

      expect(res.status).toBe(401);
      expect(mocks.runWorkers).not.toHaveBeenCalled();
    });

    it("authenticates without processing when no explicit mode is supplied", async () => {
      const res = await workerPost(
        workerRequest(WORKER_SECRET),
      );

      expect(res.status).toBe(200);

      await expect(res.json()).resolves.toMatchObject({
        ok: true,
        status: "worker_authenticated",
      });

      expect(mocks.runWorkers).not.toHaveBeenCalled();
      expect(mocks.processNextAiJob).not.toHaveBeenCalled();
      expect(mocks.processNextLineDelivery).not.toHaveBeenCalled();
    });

    it("rejects unknown worker modes without processing", async () => {
      const res = await workerPost(
        workerRequest(WORKER_SECRET, "invalid-mode"),
      );

      expect(res.status).toBe(200);
      expect(mocks.runWorkers).not.toHaveBeenCalled();
      expect(mocks.processNextAiJob).not.toHaveBeenCalled();
      expect(mocks.processNextLineDelivery).not.toHaveBeenCalled();
    });

    it("returns 503 when AI_WORKER_ENABLED is not true", async () => {
      process.env.AI_WORKER_ENABLED = "false";

      const res = await workerPost(
        workerRequest(WORKER_SECRET, "run-all"),
      );

      expect(res.status).toBe(503);
      expect(mocks.runWorkers).not.toHaveBeenCalled();
    });

    it("runs only one AI job for process-one mode", async () => {
      const res = await workerPost(
        workerRequest(WORKER_SECRET, "process-one"),
      );

      expect(res.status).toBe(200);
      expect(mocks.processNextAiJob).toHaveBeenCalledTimes(1);
      expect(mocks.processNextLineDelivery).not.toHaveBeenCalled();
      expect(mocks.runWorkers).not.toHaveBeenCalled();
    });

    it("runs only one LINE delivery for deliver-one mode", async () => {
      const res = await workerPost(
        workerRequest(WORKER_SECRET, "deliver-one"),
      );

      expect(res.status).toBe(200);
      expect(mocks.processNextLineDelivery).toHaveBeenCalledTimes(1);
      expect(mocks.processNextAiJob).not.toHaveBeenCalled();
      expect(mocks.runWorkers).not.toHaveBeenCalled();
    });

    it("runs all workers only for run-all mode", async () => {
      const res = await workerPost(
        workerRequest(WORKER_SECRET, "run-all"),
      );

      expect(res.status).toBe(200);
      expect(mocks.runWorkers).toHaveBeenCalledTimes(1);
      expect(mocks.processNextAiJob).not.toHaveBeenCalled();
      expect(mocks.processNextLineDelivery).not.toHaveBeenCalled();
    });
  });
});
