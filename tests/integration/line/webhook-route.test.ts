import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws outside Next.js's server build; neutralize it for tests.
vi.mock("server-only", () => ({}));

// The route's job is verification + parsing. The event processing itself is
// covered by the processor tests, so replace it with a spy here.
const handleLineEvents = vi.fn();
vi.mock("@/features/line/service", () => ({
  handleLineEvents: (...args: unknown[]) => handleLineEvents(...args),
}));

const SECRET = "route-test-secret";
let POST: (req: NextRequest) => Promise<Response>;

beforeAll(async () => {
  process.env.LINE_CHANNEL_SECRET = SECRET;
  process.env.LINE_CHANNEL_ACCESS_TOKEN = "test-token";
  ({ POST } = await import("@/app/api/line/webhook/route"));
});

beforeEach(() => {
  handleLineEvents.mockReset();
  handleLineEvents.mockResolvedValue({
    processed: 0,
    duplicate: 0,
    ignored: 0,
    failed: 0,
  });
});

const sign = (body: string, secret = SECRET) =>
  createHmac("sha256", secret).update(body).digest("base64");

function request(body: string, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/line/webhook", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });
}

const validEvent = {
  type: "message",
  webhookEventId: "evt-1",
  replyToken: "tok",
  source: { type: "user", userId: "Uaaa" },
  message: { id: "m1", type: "text", text: "กาแฟ 85" },
};

describe("POST /api/line/webhook", () => {
  it("rejects a request with no signature", async () => {
    const res = await POST(request(JSON.stringify({ events: [] })));
    expect(res.status).toBe(401);
    expect(handleLineEvents).not.toHaveBeenCalled();
  });

  it("rejects an invalid signature and processes nothing", async () => {
    const body = JSON.stringify({ events: [validEvent] });
    const res = await POST(
      request(body, { "x-line-signature": sign(body, "wrong") }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("INVALID_SIGNATURE");
    expect(handleLineEvents).not.toHaveBeenCalled();
  });

  it("rejects a tampered body even with a once-valid signature", async () => {
    const original = JSON.stringify({ events: [] });
    const res = await POST(
      request(JSON.stringify({ events: [validEvent] }), {
        "x-line-signature": sign(original),
      }),
    );
    expect(res.status).toBe(401);
    expect(handleLineEvents).not.toHaveBeenCalled();
  });

  it("accepts LINE's empty verification request", async () => {
    const body = JSON.stringify({ destination: "Uxxx", events: [] });
    const res = await POST(request(body, { "x-line-signature": sign(body) }));
    expect(res.status).toBe(200);
    expect((await res.json()).error).toBeNull();
  });

  it("passes only valid events to the handler and skips malformed ones", async () => {
    const body = JSON.stringify({ events: [validEvent, { bogus: true }] });
    const res = await POST(request(body, { "x-line-signature": sign(body) }));
    expect(res.status).toBe(200);
    expect(handleLineEvents).toHaveBeenCalledTimes(1);
    const passed = handleLineEvents.mock.calls[0][0] as { type: string }[];
    expect(passed).toHaveLength(1);
    expect(passed[0].type).toBe("message");
  });

  it("returns 400 for a correctly signed body that is not JSON", async () => {
    const body = "not json at all";
    const res = await POST(request(body, { "x-line-signature": sign(body) }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_JSON");
  });

  it("returns 400 when events is missing", async () => {
    const body = JSON.stringify({ hello: "world" });
    const res = await POST(request(body, { "x-line-signature": sign(body) }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
  });

  it("returns 500 so LINE can redeliver when an event failed", async () => {
    handleLineEvents.mockResolvedValue({
      processed: 0,
      duplicate: 0,
      ignored: 0,
      failed: 1,
    });
    const body = JSON.stringify({ events: [validEvent] });
    const res = await POST(request(body, { "x-line-signature": sign(body) }));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("PROCESSING_FAILED");
  });

  it("does not leak internals in error responses", async () => {
    const res = await POST(request("{}", { "x-line-signature": "bad" }));
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain(SECRET);
    expect(text).not.toMatch(/stack|at \w+ \(/i);
  });
});
