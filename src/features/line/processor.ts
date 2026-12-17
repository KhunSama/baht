
import type { LineEvent } from "@/lib/line/events";
import { parseTransactionPostback } from "@/lib/line/postback";
import { handleLineCommand } from "./commands";
import { messages } from "./messages";

/**
 * Handles ONE verified LINE event.
 *
 * Database and LINE API operations are injected through deps,
 * allowing this processor to be unit-tested without network access.
 *
 * Supports:
 * - LINE user authorization
 * - Webhook event idempotency
 * - Rich Menu commands
 * - AI transaction queueing
 * - Transaction confirmation, editing, and cancellation
 */
export type ClaimResult =
  | { outcome: "claimed"; eventRowId: string }
  | { outcome: "duplicate" };

export type ProcessorDeps = {
  /** Atomically claim an event so it is processed only once. */
  claimEvent(input: {
    webhookEventId: string | null;
    messageId: string | null;
    eventType: string;
    lineUserId: string;
  }): Promise<ClaimResult>;

  /** Record the final event status without sensitive information. */
  finishEvent(
    eventRowId: string,
    result: {
      status: "processed" | "failed";
      errorCode?: string;
    },
  ): Promise<void>;

  /** Resolve an approved and active LINE user. */
  resolveUser(
    lineUserId: string,
  ): Promise<{ id: string } | null>;

  /** Send a LINE reply. */
  reply(
    replyToken: string,
    text: string,
  ): Promise<void>;

  /** Queue a financial message for Gemini processing. */
  enqueueText(
    userId: string,
    lineUserId: string,
    messageId: string,
    text: string,
  ): Promise<void>;

  /** Confirm a transaction proposal. */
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

  /** Start editing an existing transaction proposal. */
  startEdit(
    userId: string,
    proposalId: string,
  ): Promise<boolean>;

  /** Cancel a transaction proposal. */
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

export type EventResult =
  | "processed"
  | "duplicate"
  | "ignored"
  | "failed";

/**
 * Process one verified LINE webhook event.
 */
export async function processEvent(
  event: LineEvent,
  deps: ProcessorDeps,
): Promise<EventResult> {
  const lineUserId = event.source?.userId;

  // Only one-to-one LINE conversations are supported.
  if (
    event.source?.type !== "user" ||
    !lineUserId
  ) {
    return "ignored";
  }

  const claim = await deps.claimEvent({
    webhookEventId: event.webhookEventId ?? null,
    messageId: event.message?.id ?? null,
    eventType: event.type,
    lineUserId,
  });

  if (claim.outcome === "duplicate") {
    return "duplicate";
  }

  try {
    await dispatch(event, lineUserId, deps);
  } catch (error) {
    await deps
      .finishEvent(claim.eventRowId, {
        status: "failed",
        errorCode: errorCodeFor(error),
      })
      .catch(() => undefined);

    return "failed";
  }

  await deps.finishEvent(claim.eventRowId, {
    status: "processed",
  });

  return "processed";
}

/**
 * Route LINE events to the appropriate handler.
 */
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

      // Always authorize before processing commands or messages.
      const user = await deps.resolveUser(lineUserId);

      if (!user) {
        await deps.reply(
          replyToken,
          messages.notApproved(lineUserId),
        );
        return;
      }

      // Welcome new followers.
      if (event.type === "follow") {
        await deps.reply(
          replyToken,
          messages.welcome,
        );
        return;
      }

      // Handle text messages.
      if (event.message?.type === "text") {
        const messageId = event.message.id;
        const text = event.message.text?.trim();

        // Validate text before processing.
        if (
          !text ||
          !messageId ||
          text.length > 1000
        ) {
          await deps.reply(
            replyToken,
            "กรุณาส่งข้อความสั้น ๆ ไม่เกิน 1000 ตัวอักษร",
          );
          return;
        }

        /**
         * STEP 1: Check Rich Menu commands.
         *
         * Commands are handled immediately without Gemini.
         */
        const commandReply = handleLineCommand(text);

        if (commandReply !== null) {
          await deps.reply(
            replyToken,
            commandReply,
          );
          return;
        }

        /**
         * STEP 2: Queue ordinary financial messages.
         *
         * Existing transaction processing remains unchanged.
         */
        await deps.enqueueText(
          user.id,
          lineUserId,
          messageId,
          text,
        );

        await deps.reply(
          replyToken,
          "💜 รับรายการแล้ว กำลังรอประมวลผล AI",
        );

        return;
      }

      // Unsupported message types.
      await deps.reply(
        replyToken,
        messages.unsupported,
      );
      return;
    }

    case "postback": {
      if (!replyToken) return;

      // Verify the sender before allowing any database mutation.
      const user = await deps.resolveUser(lineUserId);

      if (!user) {
        await deps.reply(
          replyToken,
          messages.notApproved(lineUserId),
        );
        return;
      }

      const postback = event.postback?.data
        ? parseTransactionPostback(
            event.postback.data,
          )
        : null;

      if (!postback) {
        await deps.reply(
          replyToken,
          "คำสั่งไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง",
        );
        return;
      }

      /**
       * Edit transaction proposal.
       */
      if (postback.action === "edit") {
        const started = await deps.startEdit(
          user.id,
          postback.proposal,
        );

        await deps.reply(
          replyToken,
          started
            ? messages.editPrompt
            : messages.editUnavailable,
        );

        return;
      }

      /**
       * Confirm transaction proposal.
       */
      if (postback.action === "confirm") {
        const result = await deps.confirmProposal(
          user.id,
          postback.proposal,
        );

        const responses = {
          confirmed:
            "✅ บันทึกรายการเรียบร้อยแล้ว!",
          already_confirmed:
            "ℹ️ รายการนี้ถูกบันทึกไปแล้ว",
          expired:
            "⌛ รายการหมดอายุแล้ว กรุณาส่งข้อความใหม่",
          not_confirmable:
            "⚠️ รายการนี้ไม่สามารถยืนยันได้",
          not_found:
            "⚠️ ไม่พบรายการนี้",
        };

        await deps.reply(
          replyToken,
          responses[result],
        );

        return;
      }

      /**
       * Cancel transaction proposal.
       */
      if (postback.action === "cancel") {
        const result = await deps.cancelProposal(
          user.id,
          postback.proposal,
        );

        const responses = {
          cancelled:
            "❌ ยกเลิกรายการเรียบร้อยแล้ว",
          already_cancelled:
            "ℹ️ รายการนี้ถูกยกเลิกไปแล้ว",
          expired:
            "⌛ รายการหมดอายุแล้ว",
          not_cancelable:
            "⚠️ ไม่สามารถยกเลิกรายการนี้ได้",
          not_found:
            "⚠️ ไม่พบรายการนี้",
        };

        await deps.reply(
          replyToken,
          responses[result],
        );

        return;
      }

      return;
    }

    // Unfollow and unsupported event types require no reply.
    default:
      return;
  }
}

/**
 * Convert errors to safe operational codes.
 * Never expose message contents, credentials, or raw errors.
 */
function errorCodeFor(error: unknown): string {
  const status = (
    error as { status?: unknown } | null
  )?.status;

  return typeof status === "number"
    ? `LINE_API_${status}`
    : "INTERNAL_ERROR";
}
