
import { describe, expect, it, vi } from "vitest";
import { processEvent, type ProcessorDeps } from
  "@/features/line/processor";
import type { LineEvent } from "@/lib/line/events";

const userId = "11111111-1111-4111-8111-111111111111";
const proposalId = "22222222-2222-4222-8222-222222222222";

function createDeps() {
  const deps = {
    claimEvent: vi.fn().mockResolvedValue({
      outcome: "claimed" as const,
      eventRowId: "33333333-3333-4333-8333-333333333333",
    }),
    finishEvent: vi.fn().mockResolvedValue(undefined),
    resolveUser: vi.fn().mockResolvedValue({ id: userId }),
    confirmProposal: vi.fn().mockResolvedValue("confirmed" as const),
    cancelProposal: vi.fn().mockResolvedValue("cancelled" as const),
    reply: vi.fn().mockResolvedValue(undefined),
    enqueueText: vi.fn().mockResolvedValue(undefined),
  } satisfies ProcessorDeps;

  return deps;
}

function makeEvent(action: string): LineEvent {
  return {
    type: "postback",
    webhookEventId: "test-event-001",
    replyToken: "test-reply-token",
    source: {
      type: "user",
      userId: "Utest-line-user",
    },
    postback: {
      data: `action=${action}&proposal=${proposalId}`,
    },
  };
}

describe("LINE transaction postback processor", () => {
  it("confirms an authorized proposal", async () => {
    const deps = createDeps();

    const result = await processEvent(
      makeEvent("confirm"),
      deps,
    );

    expect(result).toBe("processed");
    expect(deps.confirmProposal).toHaveBeenCalledWith(
      userId,
      proposalId,
    );
    expect(deps.reply).toHaveBeenCalledOnce();
  });

  it("cancels an authorized proposal", async () => {
    const deps = createDeps();

    const result = await processEvent(
      makeEvent("cancel"),
      deps,
    );

    expect(result).toBe("processed");
    expect(deps.cancelProposal).toHaveBeenCalledWith(
      userId,
      proposalId,
    );
  });

  it("does not mutate proposals for unauthorized users", async () => {
    const deps = createDeps();
    deps.resolveUser.mockResolvedValue(null);

    await processEvent(makeEvent("confirm"), deps);

    expect(deps.confirmProposal).not.toHaveBeenCalled();
    expect(deps.cancelProposal).not.toHaveBeenCalled();
  });

  it("does not mutate proposals for Edit", async () => {
    const deps = createDeps();

    await processEvent(makeEvent("edit"), deps);

    expect(deps.confirmProposal).not.toHaveBeenCalled();
    expect(deps.cancelProposal).not.toHaveBeenCalled();
  });

  it("does not process duplicate webhook events", async () => {
    const deps = createDeps();
    deps.claimEvent.mockResolvedValue({
      outcome: "duplicate",
    });

    const result = await processEvent(
      makeEvent("confirm"),
      deps,
    );

    expect(result).toBe("duplicate");
    expect(deps.confirmProposal).not.toHaveBeenCalled();
    expect(deps.reply).not.toHaveBeenCalled();
  });

  it("records a failed confirmation operation", async () => {
    const deps = createDeps();
    deps.confirmProposal.mockRejectedValue(
      new Error("Database unavailable"),
    );

    const result = await processEvent(
      makeEvent("confirm"),
      deps,
    );

    expect(result).toBe("failed");
    expect(deps.finishEvent).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: "failed" }),
    );
  });
});
