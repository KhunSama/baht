import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const jobs = vi.hoisted(() => ({
  claimAiJob: vi.fn(),
  completeAiJob: vi.fn(),
  failAiJob: vi.fn(),
  finalizeAiProposal: vi.fn(),
}));
const proposals = vi.hoisted(() => ({
  cancelTransactionProposal: vi.fn(),
  createTransactionProposal: vi.fn(),
  getTransactionProposal: vi.fn(),
}));
const processTransaction = vi.hoisted(() => vi.fn());
const pushMessages = vi.hoisted(() => vi.fn());

vi.mock("@/features/ai/jobs", () => jobs);
vi.mock("@/features/transactions/proposals", () => proposals);
vi.mock("@/features/ai/process-transaction", () => ({ processTransaction }));
vi.mock("@/lib/line/client", () => ({ pushMessages }));

import { processNextAiJob } from "@/features/ai/worker";
import { messages } from "@/features/line/messages";

const job = {
  id: "job-1",
  user_id: "user-1",
  line_user_id: "U1",
  line_message_id: "m1",
  message_text: "hello",
  lease_token: "lease",
  attempts: 1,
  max_attempts: 3,
  edit_proposal_id: null as string | null,
  created_at: "2026-12-17T03:00:00Z",
};
const sent = (text: string) =>
  expect(pushMessages).toHaveBeenCalledWith(
    "U1",
    [{ type: "text", text }],
    "job-1",
  );

beforeEach(() => {
  vi.resetAllMocks();
  jobs.claimAiJob.mockResolvedValue(job);
  jobs.completeAiJob.mockResolvedValue(true);
  jobs.failAiJob.mockResolvedValue(true);
  pushMessages.mockResolvedValue(undefined);
});

describe("processNextAiJob", () => {
  it.each([
    ["not_transaction", messages.notTransaction],
    ["needs_clarification", messages.needsClarification],
  ])("tells the user about %s", async (status, text) => {
    processTransaction.mockResolvedValue({ status });
    await processNextAiJob();
    sent(text);
  });

  it("tells the user only after the last failed attempt", async () => {
    processTransaction.mockRejectedValue(new Error("boom"));
    await processNextAiJob();
    expect(pushMessages).not.toHaveBeenCalled();

    jobs.claimAiJob.mockResolvedValue({ ...job, attempts: 3 });
    await processNextAiJob();
    sent(messages.processingFailed);
  });

  it("does not replace a proposal that was already confirmed", async () => {
    jobs.claimAiJob.mockResolvedValue({ ...job, edit_proposal_id: "p1" });
    proposals.getTransactionProposal.mockResolvedValue({ id: "p1" });
    proposals.cancelTransactionProposal.mockResolvedValue("not_cancelable");
    await processNextAiJob();
    expect(processTransaction).not.toHaveBeenCalled();
    sent(messages.editUnavailable);
  });
});
