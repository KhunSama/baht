
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const jobs = vi.hoisted(() => ({
  claimAiJob: vi.fn(),
  completeAiJob: vi.fn(),
  failAiJob: vi.fn(),
  finalizeAiProposal: vi.fn(),
  deferAiJob: vi.fn(),
}));

const proposals = vi.hoisted(() => ({
  cancelTransactionProposal: vi.fn(),
  createTransactionProposal: vi.fn(),
  getTransactionProposal: vi.fn(),
}));

const processTransaction = vi.hoisted(() => vi.fn());
const pushMessages = vi.hoisted(() => vi.fn());

vi.mock("@/features/ai/jobs", () => jobs);

vi.mock("@/features/ai/usage", () => ({
  AiQuotaExceededError: class AiQuotaExceededError extends Error {
    constructor() {
      super("AI usage quota exceeded");
      this.name = "AiQuotaExceededError";
    }
  },
}));

vi.mock("@/features/transactions/proposals", () => proposals);

vi.mock("@/features/ai/process-transaction", () => ({
  processTransaction,
  AiStageLeaseExpiredError: class AiStageLeaseExpiredError extends Error {
    constructor() {
      super("AI stage lease expired or persistence failed");
      this.name = "AiStageLeaseExpiredError";
    }
  },
}));

vi.mock("@/lib/line/client", () => ({
  pushMessages,
}));

import { processNextAiJob } from "@/features/ai/worker";
import { AiQuotaExceededError } from "@/features/ai/usage";
import { messages } from "@/features/line/messages";

const job = {
  id: "11111111-1111-4111-8111-111111111111",
  user_id: "22222222-2222-4222-8222-222222222222",
  line_user_id: "U1",
  line_message_id: "m1",
  message_text: "hello",
  lease_token: "33333333-3333-4333-8333-333333333333",
  attempts: 1,
  max_attempts: 3,
  edit_proposal_id: null as string | null,
  created_at: "2026-12-17T03:00:00Z",
};

beforeEach(() => {
  vi.resetAllMocks();

  jobs.claimAiJob.mockResolvedValue(job);
  jobs.completeAiJob.mockResolvedValue(true);
  jobs.failAiJob.mockResolvedValue(true);
  jobs.finalizeAiProposal.mockResolvedValue(true);
  jobs.deferAiJob.mockResolvedValue(true);

  pushMessages.mockResolvedValue(undefined);
});

describe("processNextAiJob", () => {
  it.each([
    ["not_transaction", messages.notTransaction],
    ["needs_clarification", messages.needsClarification],
  ])("tells the user about %s", async (status, text) => {
    processTransaction.mockResolvedValue({ status });

    await processNextAiJob();

    expect(pushMessages).toHaveBeenCalledWith(
      "U1",
      [{ type: "text", text }],
      job.id,
    );
  });

  it("tells the user only after the last failed attempt", async () => {
    processTransaction.mockRejectedValue(new Error("boom"));

    await processNextAiJob();

    expect(pushMessages).not.toHaveBeenCalled();

    jobs.claimAiJob.mockResolvedValue({
      ...job,
      attempts: 3,
    });

    await processNextAiJob();

    expect(pushMessages).toHaveBeenCalledWith(
      "U1",
      [{ type: "text", text: messages.processingFailed }],
      job.id,
    );
  });

  it("does not replace a proposal that was already confirmed", async () => {
    jobs.claimAiJob.mockResolvedValue({
      ...job,
      edit_proposal_id: "p1",
    });

    proposals.getTransactionProposal.mockResolvedValue({
      id: "p1",
    });

    proposals.cancelTransactionProposal.mockResolvedValue(
      "not_cancelable",
    );

    await processNextAiJob();

    expect(processTransaction).not.toHaveBeenCalled();

    expect(pushMessages).toHaveBeenCalledWith(
      "U1",
      [{ type: "text", text: messages.editUnavailable }],
      job.id,
    );
  });

  it("defers a job when the Gemini quota is exhausted", async () => {
    processTransaction.mockRejectedValue(
      new AiQuotaExceededError(),
    );

    const result = await processNextAiJob();

    expect(result).toEqual({
      status: "quota_deferred",
    });

    expect(jobs.deferAiJob).toHaveBeenCalledWith(
      job.id,
      job.lease_token,
    );

    expect(jobs.failAiJob).not.toHaveBeenCalled();
    expect(jobs.completeAiJob).not.toHaveBeenCalled();

    expect(pushMessages).toHaveBeenCalledWith(
      "U1",
      [
        {
          type: "text",
          text: expect.stringContaining("โควตา AI"),
        },
      ],
      job.lease_token,
    );
  });

  it("returns lease_expired if quota deferral loses its lease", async () => {
    processTransaction.mockRejectedValue(
      new AiQuotaExceededError(),
    );

    jobs.deferAiJob.mockResolvedValue(false);

    const result = await processNextAiJob();

    expect(result).toEqual({
      status: "lease_expired",
    });

    expect(jobs.deferAiJob).toHaveBeenCalledWith(
      job.id,
      job.lease_token,
    );

    expect(jobs.failAiJob).not.toHaveBeenCalled();
    expect(pushMessages).not.toHaveBeenCalled();
  });
});
