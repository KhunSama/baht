
import { beforeEach, describe, expect, it, vi } from "vitest";
import { messages } from "@/features/line/messages";
import {
  processEvent,
  type ProcessorDeps,
} from "@/features/line/processor";
import type { LineEvent } from "@/lib/line/events";

const APPROVED = "Uapproved";
const STRANGER = "Ustranger";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const PROPOSAL_ID = "22222222-2222-4222-8222-222222222222";

const RETRY_AT = "2026-12-24T00:00:00+07:00";

function makeDeps(overrides: Partial<ProcessorDeps> = {}) {
  const defaults: ProcessorDeps = {
    claimEvent: vi.fn(async () => ({
      outcome: "claimed" as const,
      eventRowId: "row-1",
    })),

    finishEvent: vi.fn(async () => undefined),

    resolveUser: vi.fn(async (id: string) =>
      id === APPROVED ? { id: USER_ID } : null,
    ),

    reply: vi.fn(async () => undefined),

    // Default behavior: message successfully queued.
    enqueueText: vi.fn(async () => ({
      status: "queued" as const,
    })),

    enqueueImage: vi.fn(async () => undefined),

    confirmProposal: vi.fn(async () => "confirmed" as const),

    startEdit: vi.fn(async () => true),

    cancelProposal: vi.fn(async () => "cancelled" as const),
  };

  return {
    ...defaults,
    ...overrides,
  } satisfies ProcessorDeps;
}

const textEvent = (
  userId: string,
  text = "ค่าข้าว 120 บาท",
): LineEvent => ({
  type: "message",
  webhookEventId: "evt-1",
  replyToken: "reply-token",
  source: { type: "user", userId },
  message: { id: "msg-1", type: "text", text },
});

const postbackEvent = (
  userId: string,
  action: "confirm" | "edit" | "cancel",
): LineEvent => ({
  type: "postback",
  webhookEventId: `postback-${action}`,
  replyToken: "postback-reply-token",
  source: { type: "user", userId },
  postback: {
    data: `action=${action}&proposal=${PROPOSAL_ID}`,
  },
});

let deps: ReturnType<typeof makeDeps>;

beforeEach(() => {
  deps = makeDeps();
});

describe("approved user", () => {
  it("gets a reply to a text message and the event is marked processed", async () => {
    expect(await processEvent(textEvent(APPROVED), deps)).toBe("processed");

    expect(deps.enqueueText).toHaveBeenCalledWith(
      USER_ID,
      APPROVED,
      "msg-1",
      "ค่าข้าว 120 บาท",
    );

    expect(deps.reply).toHaveBeenCalledWith(
      "reply-token",
      expect.stringContaining("กำลังรอประมวลผล"),
    );

    expect(deps.finishEvent).toHaveBeenCalledWith("row-1", {
      status: "processed",
    });
  });

  it("handles a successfully queued message", async () => {
    deps = makeDeps({
      enqueueText: vi.fn(async () => ({
        status: "queued" as const,
      })),
    });

    expect(await processEvent(textEvent(APPROVED), deps)).toBe("processed");

    expect(deps.reply).toHaveBeenCalledWith(
      "reply-token",
      expect.stringContaining("กำลังรอประมวลผล"),
    );

    expect(deps.finishEvent).toHaveBeenCalledWith("row-1", {
      status: "processed",
    });
  });

  it("handles duplicate messages without sending a processing acknowledgement", async () => {
    deps = makeDeps({
      enqueueText: vi.fn(async () => ({
        status: "duplicate" as const,
      })),
    });

    expect(await processEvent(textEvent(APPROVED), deps)).toBe("processed");

    expect(deps.enqueueText).toHaveBeenCalledOnce();

    expect(deps.reply).toHaveBeenCalledOnce();

    expect(deps.reply).toHaveBeenCalledWith(
      "reply-token",
      expect.stringContaining("ได้รับข้อความนี้แล้ว"),
    );

    expect(deps.reply).not.toHaveBeenCalledWith(
      "reply-token",
      expect.stringContaining("กำลังรอประมวลผล"),
    );
  });

  it("rejects messages when the daily quota is exhausted", async () => {
    deps = makeDeps({
      enqueueText: vi.fn(async () => ({
        status: "quota_exceeded" as const,
        retryAt: RETRY_AT,
      })),
    });

    expect(await processEvent(textEvent(APPROVED), deps)).toBe("processed");

    expect(deps.enqueueText).toHaveBeenCalledOnce();

    expect(deps.reply).toHaveBeenCalledOnce();

    expect(deps.reply).toHaveBeenCalledWith(
      "reply-token",
      expect.stringContaining("ใช้โควต้าการบันทึกรายการครบแล้ว"),
    );

    expect(deps.reply).toHaveBeenCalledWith(
      "reply-token",
      expect.stringContaining("00:00"),
    );

    expect(deps.reply).not.toHaveBeenCalledWith(
      "reply-token",
      expect.stringContaining("กำลังรอประมวลผล"),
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

  it("queues an image message for background receipt ingestion", async () => {
    const event: LineEvent = {
      ...textEvent(APPROVED),
      message: { id: "image-message-1", type: "image" },
    };

    expect(await processEvent(event, deps)).toBe("processed");
    expect(deps.enqueueImage).toHaveBeenCalledWith(
      USER_ID,
      APPROVED,
      "image-message-1",
    );
    expect(deps.enqueueText).not.toHaveBeenCalled();
    expect(deps.reply).toHaveBeenCalledWith(
      "reply-token",
      messages.receiptReceived,
    );
  });

  it.each(["sticker", "audio", "video"])(
    "gets a polite unsupported reply for %s messages",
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

  it("handles unfollow without replying", async () => {
    const event: LineEvent = {
      type: "unfollow",
      source: { type: "user", userId: APPROVED },
    };

    expect(await processEvent(event, deps)).toBe("processed");
    expect(deps.reply).not.toHaveBeenCalled();
  });
});

describe("Phase 3 transaction postbacks", () => {
  it("confirms a transaction for an approved user", async () => {
    const result = await processEvent(
      postbackEvent(APPROVED, "confirm"),
      deps,
    );

    expect(result).toBe("processed");
    expect(deps.resolveUser).toHaveBeenCalledWith(APPROVED);
    expect(deps.confirmProposal).toHaveBeenCalledWith(USER_ID, PROPOSAL_ID);
    expect(deps.cancelProposal).not.toHaveBeenCalled();

    expect(deps.reply).toHaveBeenCalledWith(
      "postback-reply-token",
      expect.stringContaining("บันทึกรายการ"),
    );

    expect(deps.finishEvent).toHaveBeenCalledWith("row-1", {
      status: "processed",
    });
  });

  it("cancels a transaction for an approved user", async () => {
    const result = await processEvent(
      postbackEvent(APPROVED, "cancel"),
      deps,
    );

    expect(result).toBe("processed");

    expect(deps.cancelProposal).toHaveBeenCalledWith(USER_ID, PROPOSAL_ID);
    expect(deps.confirmProposal).not.toHaveBeenCalled();

    expect(deps.reply).toHaveBeenCalledWith(
      "postback-reply-token",
      expect.stringContaining("ยกเลิกรายการ"),
    );
  });

  it("handles Edit without modifying a transaction", async () => {
    const result = await processEvent(
      postbackEvent(APPROVED, "edit"),
      deps,
    );

    expect(result).toBe("processed");

    expect(deps.confirmProposal).not.toHaveBeenCalled();
    expect(deps.cancelProposal).not.toHaveBeenCalled();

    expect(deps.reply).toHaveBeenCalledWith(
      "postback-reply-token",
      messages.editPrompt,
    );
  });

  it("rejects malformed postback data", async () => {
    const event: LineEvent = {
      ...postbackEvent(APPROVED, "confirm"),
      postback: {
        data: "action=confirm",
      },
    };

    expect(await processEvent(event, deps)).toBe("processed");

    expect(deps.confirmProposal).not.toHaveBeenCalled();
    expect(deps.cancelProposal).not.toHaveBeenCalled();
    expect(deps.reply).toHaveBeenCalledOnce();
  });

  it("does not process duplicate postback events", async () => {
    deps = makeDeps({
      claimEvent: vi.fn(async () => ({
        outcome: "duplicate" as const,
      })),
    });

    expect(
      await processEvent(postbackEvent(APPROVED, "confirm"), deps),
    ).toBe("duplicate");

    expect(deps.resolveUser).not.toHaveBeenCalled();
    expect(deps.confirmProposal).not.toHaveBeenCalled();
    expect(deps.cancelProposal).not.toHaveBeenCalled();
    expect(deps.reply).not.toHaveBeenCalled();
  });

  it("records failed confirmation operations", async () => {
    deps = makeDeps({
      confirmProposal: vi.fn(async () => {
        throw new Error("Database unavailable");
      }),
    });

    const result = await processEvent(
      postbackEvent(APPROVED, "confirm"),
      deps,
    );

    expect(result).toBe("failed");

    expect(deps.finishEvent).toHaveBeenCalledWith("row-1", {
      status: "failed",
      errorCode: "INTERNAL_ERROR",
    });
  });
});

describe("user who is not approved", () => {
  it("is told Baht is invite-only and shown their own LINE id", async () => {
    expect(await processEvent(textEvent(STRANGER), deps)).toBe("processed");

    const [, text] = vi.mocked(deps.reply).mock.calls[0];

    expect(text).toBe(messages.notApproved(STRANGER));
    expect(text).toContain(STRANGER);
    expect(text).not.toContain("กำลังรอประมวลผล");
  });

  it("cannot confirm another user's transaction", async () => {
    const result = await processEvent(
      postbackEvent(STRANGER, "confirm"),
      deps,
    );

    expect(result).toBe("processed");

    expect(deps.confirmProposal).not.toHaveBeenCalled();
    expect(deps.cancelProposal).not.toHaveBeenCalled();

    expect(deps.reply).toHaveBeenCalledWith(
      "postback-reply-token",
      messages.notApproved(STRANGER),
    );
  });

  it("cannot cancel another user's transaction", async () => {
    const result = await processEvent(
      postbackEvent(STRANGER, "cancel"),
      deps,
    );

    expect(result).toBe("processed");

    expect(deps.confirmProposal).not.toHaveBeenCalled();
    expect(deps.cancelProposal).not.toHaveBeenCalled();
  });
});

describe("safety and idempotency", () => {
  it("skips a duplicate event entirely: no lookup, no reply", async () => {
    deps = makeDeps({
      claimEvent: vi.fn(async () => ({
        outcome: "duplicate" as const,
      })),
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
      const event: LineEvent = {
        ...textEvent(APPROVED),
        source,
      };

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
    await processEvent(
      textEvent(STRANGER, `my id is ${APPROVED}`),
      deps,
    );

    expect(deps.resolveUser).toHaveBeenCalledWith(STRANGER);
  });

  it("marks the event failed with a safe code when the LINE reply fails", async () => {
    deps = makeDeps({
      reply: vi.fn(async () => {
        throw Object.assign(
          new Error("boom: secret details"),
          { status: 429 },
        );
      }),
    });

    expect(await processEvent(textEvent(APPROVED), deps)).toBe("failed");

    expect(deps.finishEvent).toHaveBeenCalledWith("row-1", {
      status: "failed",
      errorCode: "LINE_API_429",
    });
  });

  it("uses a generic code for unexpected errors", async () => {
    deps = makeDeps({
      resolveUser: vi.fn(async () => {
        throw new Error("db password is secret");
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
        throw new Error("LINE unavailable");
      }),
      finishEvent: vi.fn(async () => {
        throw new Error("Database unavailable");
      }),
    });

    expect(await processEvent(textEvent(APPROVED), deps)).toBe("failed");
  });
});
