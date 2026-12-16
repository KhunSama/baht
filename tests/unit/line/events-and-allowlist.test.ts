import { describe, expect, it } from "vitest";
import { parseAllowedUserIds } from "@/features/line/allowlist";
import { parseLineEvents, webhookBodySchema } from "@/lib/line/events";

describe("parseAllowedUserIds", () => {
  it("splits, trims and drops empty entries", () => {
    expect([...parseAllowedUserIds(" Uaaa , Ubbb,, ,Uccc ")]).toEqual([
      "Uaaa",
      "Ubbb",
      "Uccc",
    ]);
  });

  it("treats undefined and empty as 'nobody approved'", () => {
    expect(parseAllowedUserIds(undefined).size).toBe(0);
    expect(parseAllowedUserIds("").size).toBe(0);
    expect(parseAllowedUserIds(" , ").size).toBe(0);
  });
});

describe("webhook body parsing", () => {
  it("accepts LINE's empty verification payload", () => {
    const body = webhookBodySchema.parse({ destination: "Uxxx", events: [] });
    expect(parseLineEvents(body.events)).toEqual({
      events: [],
      invalidCount: 0,
    });
  });

  it("rejects a body without an events array", () => {
    expect(webhookBodySchema.safeParse({}).success).toBe(false);
    expect(webhookBodySchema.safeParse({ events: "nope" }).success).toBe(false);
  });

  it("keeps valid events, counts malformed ones, and ignores unknown fields", () => {
    const parsed = parseLineEvents([
      {
        type: "message",
        webhookEventId: "evt-1",
        replyToken: "tok",
        source: { type: "user", userId: "Uaaa" },
        message: { id: "m1", type: "text", text: "กาแฟ 85" },
        someFutureField: { anything: true },
      },
      { noType: true },
      "garbage",
      null,
      { type: "unfollow", source: { type: "user", userId: "Ubbb" } },
    ]);
    expect(parsed.events.map((e) => e.type)).toEqual(["message", "unfollow"]);
    expect(parsed.invalidCount).toBe(3);
  });

  it("allows events without a user id (group/room sources)", () => {
    const parsed = parseLineEvents([
      { type: "message", source: { type: "group", groupId: "Gxxx" } },
    ]);
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0].source?.userId).toBeUndefined();
  });
});
