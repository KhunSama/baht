import { beforeEach, describe, expect, it, vi } from "vitest";
import { messages } from "@/features/line/messages";
import { processEvent, type ProcessorDeps } from "@/features/line/processor";
import type { LineEvent } from "@/lib/line/events";

const APPROVED = "Uapproved";
const STRANGER = "Ustranger";

function makeDeps(overrides: Partial<ProcessorDeps> = {}) {
  const deps = {
    claimEvent: vi.fn(async () => ({
      outcome: "claimed" as const,
      eventRowId: "row-1",
    })),
    finishEvent: vi.fn(async () => undefined),
    resolveUser: vi.fn(async (id: string) =>
      id === APPROVED ? { id: "internal-1" } : null,
    ),
    reply: vi.fn(async () => undefined),
    ...overrides,
  };
  return deps satisfies ProcessorDeps;
}

const textEvent = (userId: string, text = "ค่าข้าว 120 บาท"): LineEvent => ({
  type: "message",
  webhookEventId: "evt-1",
  replyToken: "reply-token",
  source: { type: "user", userId },
  message: { id: "msg-1", type: "text", text },
});

let deps: ReturnType<typeof makeDeps>;
beforeEach(() => {
  deps = makeDeps();
});

describe("approved user", () => {
  it("gets a reply to a text message and the event is marked processed", async () => {
    expect(await processEvent(textEvent(APPROVED), deps)).toBe("processed");
    expect(deps.reply).toHaveBeenCalledWith(
      "reply-token",
      messages.textReceived,
    );
    expect(deps.finishEvent).toHaveBeenCalledWith("row-1", {
      status: "processed",
    });
  });

  it("gets a welcome message on follow", async () => {
    const event: LineEvent = {
      type: "follow",
      replyToken: "t",
      source: { type: "user", userId: APPROVED },
    };
    expect(await processEvent(event, deps)).toBe("processed");
    expect(deps.reply).toHaveBeenCalledWith("t", messages.welcome);
  });

  it.each(["image", "sticker", "audio", "video"])(
    "gets a polite 'unsupported' reply for %s messages",
    async (type) => {
      const event: LineEvent = {
        ...textEvent(APPROVED),
        message: { id: "m", type },
      };
      expect(await processEvent(event, deps)).toBe("processed");
      expect(deps.reply).toHaveBeenCalledWith(
        "reply-token",
        messages.unsupported,
      );
    },
  );

  it("does not reply to postbacks yet (Phase 3) but still records them", async () => {
    const event: LineEvent = {
      type: "postback",
      replyToken: "t",
      source: { type: "user", userId: APPROVED },
      postback: { data: "action=confirm" },
    };
    expect(await processEvent(event, deps)).toBe("processed");
    expect(deps.reply).not.toHaveBeenCalled();
  });

  it("handles unfollow (blocked) without replying", async () => {
    const event: LineEvent = {
      type: "unfollow",
      source: { type: "user", userId: APPROVED },
    };
    expect(await processEvent(event, deps)).toBe("processed");
    expect(deps.reply).not.toHaveBeenCalled();
  });
});

describe("user who is not approved", () => {
  it("is told Baht is invite-only and shown their own LINE id", async () => {
    expect(await processEvent(textEvent(STRANGER), deps)).toBe("processed");
    const [, text] = vi.mocked(deps.reply).mock.calls[0];
    expect(text).toBe(messages.notApproved(STRANGER));
    expect(text).toContain(STRANGER);
    expect(text).not.toContain(messages.textReceived);
  });

  it("gets nothing for a postback", async () => {
    const event: LineEvent = {
      type: "postback",
      replyToken: "t",
      source: { type: "user", userId: STRANGER },
      postback: { data: "action=confirm" },
    };
    await processEvent(event, deps);
    expect(deps.reply).not.toHaveBeenCalled();
  });
});

describe("safety and idempotency", () => {
  it("skips a duplicate event entirely: no lookup, no reply", async () => {
    deps = makeDeps({
      claimEvent: vi.fn(async () => ({ outcome: "duplicate" as const })),
    });
    expect(await processEvent(textEvent(APPROVED), deps)).toBe("duplicate");
    expect(deps.resolveUser).not.toHaveBeenCalled();
    expect(deps.reply).not.toHaveBeenCalled();
    expect(deps.finishEvent).not.toHaveBeenCalled();
  });

  it("ignores group and room events before touching anything", async () => {
    for (const source of [
      { type: "group", userId: "Uinside" },
      { type: "room" },
    ]) {
      const event: LineEvent = { ...textEvent(APPROVED), source };
      expect(await processEvent(event, deps)).toBe("ignored");
    }
    expect(deps.claimEvent).not.toHaveBeenCalled();
    expect(deps.reply).not.toHaveBeenCalled();
  });

  it("ignores events with no source user id", async () => {
    const event: LineEvent = {
      ...textEvent(APPROVED),
      source: { type: "user" },
    };
    expect(await processEvent(event, deps)).toBe("ignored");
  });

  it("uses only the verified source user id, never an id from message text", async () => {
    await processEvent(textEvent(STRANGER, `my id is ${APPROVED}`), deps);
    expect(deps.resolveUser).toHaveBeenCalledWith(STRANGER);
  });

  it("marks the event failed with a safe code when the LINE reply fails", async () => {
    deps = makeDeps({
      reply: vi.fn(async () => {
        throw Object.assign(new Error("boom: secret details"), { status: 429 });
      }),
    });
    expect(await processEvent(textEvent(APPROVED), deps)).toBe("failed");
    expect(deps.finishEvent).toHaveBeenCalledWith("row-1", {
      status: "failed",
      errorCode: "LINE_API_429",
    });
  });

  it("uses a generic code for unexpected errors (no message leaked)", async () => {
    deps = makeDeps({
      resolveUser: vi.fn(async () => {
        throw new Error("db password is hunter2");
      }),
    });
    expect(await processEvent(textEvent(APPROVED), deps)).toBe("failed");
    expect(deps.finishEvent).toHaveBeenCalledWith("row-1", {
      status: "failed",
      errorCode: "INTERNAL_ERROR",
    });
  });

  it("still reports failed if recording the failure also fails", async () => {
    deps = makeDeps({
      reply: vi.fn(async () => {
        throw new Error("x");
      }),
      finishEvent: vi.fn(async () => {
        throw new Error("db down");
      }),
    });
    expect(await processEvent(textEvent(APPROVED), deps)).toBe("failed");
  });
});
