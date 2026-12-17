import type { LineEvent } from "@/lib/line/events";
import { parseTransactionPostback } from "@/lib/line/postback";
import { messages } from "./messages";

/**
 * Handles ONE verified LINE event.
 *
 * All side effects (database, LINE API) are injected through `deps`, so this
 * file holds only the decisions and can be unit-tested without a network.
 * Real dependencies are wired up in `service.ts`.
 *
 * Phase 2 scope: identify the sender, enforce the allowlist, avoid duplicate
 * work, and send a basic reply. Reading transactions arrives in Phase 3.
 */
export type ClaimResult =
  { outcome: "claimed"; eventRowId: string } | { outcome: "duplicate" };

export type ProcessorDeps = {
  /** Atomically claim an event id so it is processed only once. */
  claimEvent(input: {
    webhookEventId: string | null;
    messageId: string | null;
    eventType: string;
    lineUserId: string;
  }): Promise<ClaimResult>;
  /** Record how processing ended. `errorCode` must be safe (no personal data). */
  finishEvent(
    eventRowId: string,
    result: { status: "processed" | "failed"; errorCode?: string },
  ): Promise<void>;
  /** Returns the internal user if the LINE account is approved, else null. */
  resolveUser(lineUserId: string): Promise<{ id: string } | null>;
  reply(replyToken: string, text: string): Promise<void>;
  enqueueText(
    userId: string,
    lineUserId: string,
    messageId: string,
    text: string,
  ): Promise<void>;

  confirmProposal(
    userId: string,
    proposalId: string,
  ): Promise<
    | "confirmed"
    | "already_confirmed"
    | "expired"
    | "not_confirmable"
    | "not_found"
  >;

  /** Remember which proposal the next message corrects. False if not editable. */
  startEdit(userId: string, proposalId: string): Promise<boolean>;

  cancelProposal(
    userId: string,
    proposalId: string,
  ): Promise<
    | "cancelled"
    | "already_cancelled"
    | "expired"
    | "not_cancelable"
    | "not_found"
  >;
};

export type EventResult = "processed" | "duplicate" | "ignored" | "failed";

export async function processEvent(
  event: LineEvent,
  deps: ProcessorDeps,
): Promise<EventResult> {
  // Only one-to-one chats are supported. Group/room events may not even carry
  // a user id, so they are ignored safely (context.md section 6.2).
  const lineUserId = event.source?.userId;
  if (event.source?.type !== "user" || !lineUserId) return "ignored";

  const claim = await deps.claimEvent({
    webhookEventId: event.webhookEventId ?? null,
    messageId: event.message?.id ?? null,
    eventType: event.type,
    lineUserId,
  });
  if (claim.outcome === "duplicate") return "duplicate";

  try {
    await dispatch(event, lineUserId, deps);
  } catch (error) {
    await deps
      .finishEvent(claim.eventRowId, {
        status: "failed",
        errorCode: errorCodeFor(error),
      })
      // Recording the failure must never mask the original problem.
      .catch(() => undefined);
    return "failed";
  }

  await deps.finishEvent(claim.eventRowId, { status: "processed" });
  return "processed";
}

async function dispatch(
  event: LineEvent,
  lineUserId: string,
  deps: ProcessorDeps,
): Promise<void> {
  const replyToken = event.replyToken;

  switch (event.type) {
    case "follow":
    case "message": {
      if (!replyToken) return;

      const user = await deps.resolveUser(lineUserId);
      if (!user) {
        await deps.reply(replyToken, messages.notApproved(lineUserId));
        return;
      }

      if (event.type === "follow") {
        await deps.reply(replyToken, messages.welcome);
      } else if (event.message?.type === "text") {
        const messageId = event.message.id;
        const text = event.message.text?.trim();
        if (!text || !messageId || text.length > 1000) {
          await deps.reply(replyToken, "กรุณาส่งข้อความสั้น ๆ ไม่เกิน 1000 ตัวอักษร");
          return;
        }
        await deps.enqueueText(user.id, lineUserId, messageId, text);
        await deps.reply(replyToken, "💜 รับรายการแล้ว กำลังรอประมวลผล AI");
      } else {
        // Images (receipts) arrive in Phase 5; stickers, audio, etc. stay unsupported.
        await deps.reply(replyToken, messages.unsupported);
      }
      return;
    }

    case "postback": {
      if (!replyToken) return;

      // Verify that this LINE user is approved and active.
      const user = await deps.resolveUser(lineUserId);

      if (!user) {
        await deps.reply(replyToken, messages.notApproved(lineUserId));
        return;
      }

      const postback = event.postback?.data
        ? parseTransactionPostback(event.postback.data)
        : null;

      if (!postback) {
        await deps.reply(replyToken, "คำสั่งไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง");
        return;
      }

      if (postback.action === "edit") {
        const started = await deps.startEdit(user.id, postback.proposal);
        await deps.reply(
          replyToken,
          started ? messages.editPrompt : messages.editUnavailable,
        );
        return;
      }

      if (postback.action === "confirm") {
        const result = await deps.confirmProposal(user.id, postback.proposal);

        const responses = {
          confirmed: "✅ บันทึกรายการเรียบร้อยแล้ว!",
          already_confirmed: "ℹ️ รายการนี้ถูกบันทึกไปแล้ว",
          expired: "⌛ รายการหมดอายุแล้ว กรุณาส่งข้อความใหม่",
          not_confirmable: "⚠️ รายการนี้ไม่สามารถยืนยันได้",
          not_found: "⚠️ ไม่พบรายการนี้",
        };

        await deps.reply(replyToken, responses[result]);
        return;
      }

      if (postback.action === "cancel") {
        const result = await deps.cancelProposal(user.id, postback.proposal);

        const responses = {
          cancelled: "❌ ยกเลิกรายการเรียบร้อยแล้ว",
          already_cancelled: "ℹ️ รายการนี้ถูกยกเลิกไปแล้ว",
          expired: "⌛ รายการหมดอายุแล้ว",
          not_cancelable: "⚠️ ไม่สามารถยกเลิกรายการนี้ได้",
          not_found: "⚠️ ไม่พบรายการนี้",
        };

        await deps.reply(replyToken, responses[result]);
        return;
      }

      return;
    }

    // Postbacks (Confirm / Edit / Cancel buttons) arrive in Phase 3.
    // "unfollow" (user blocked the bot) has no reply token and needs no action.
    default:
      return;
  }
}

function errorCodeFor(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? `LINE_API_${status}` : "INTERNAL_ERROR";
}
