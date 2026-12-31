
import type { LineEvent } from "@/lib/line/events";
import { parseTransactionPostback } from "@/lib/line/postback";
import { handleLineCommand } from "./commands";
import { messages } from "./messages";

/**
 * Result of atomically enqueueing a LINE message.
 */
export type EnqueueResult =
  | { status: "queued" }
  | { status: "duplicate" }
  | {
      status: "quota_exceeded";
      retryAt: string;
    };

export type ClaimResult =
  | { outcome: "claimed"; eventRowId: string }
  | { outcome: "duplicate" };

export type ProcessorDeps = {
  claimEvent(input: {
    webhookEventId: string | null;
    messageId: string | null;
    eventType: string;
    lineUserId: string;
  }): Promise<ClaimResult>;

  finishEvent(
    eventRowId: string,
    result: {
      status: "processed" | "failed";
      errorCode?: string;
    },
  ): Promise<void>;

  resolveUser(
    lineUserId: string,
  ): Promise<{ id: string } | null>;

  reply(
    replyToken: string,
    text: string,
  ): Promise<void>;

  enqueueText(
    userId: string,
    lineUserId: string,
    messageId: string,
    text: string,
  ): Promise<EnqueueResult>;

  enqueueImage(
    userId: string,
    lineUserId: string,
    messageId: string,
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

  startEdit(
    userId: string,
    proposalId: string,
  ): Promise<boolean>;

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

export async function processEvent(
  event: LineEvent,
  deps: ProcessorDeps,
): Promise<EventResult> {
  const lineUserId = event.source?.userId;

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
 * Format the next available quota time in Bangkok timezone.
 */
function formatQuotaMessage(retryAt: string): string {
  const resetDate = new Date(retryAt);

  if (Number.isNaN(resetDate.getTime())) {
    return "💜 วันนี้คุณใช้โควต้าการบันทึกรายการครบแล้วครับ กรุณาลองใหม่อีกครั้งในวันพรุ่งนี้";
  }

  const formattedTime = new Intl.DateTimeFormat(
    "th-TH",
    {
      timeZone: "Asia/Bangkok",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    },
  ).format(resetDate);

  const formattedDate = new Intl.DateTimeFormat(
    "th-TH",
    {
      timeZone: "Asia/Bangkok",
      day: "numeric",
      month: "long",
      year: "numeric",
    },
  ).format(resetDate);

  return [
    "💜 วันนี้คุณใช้โควต้าการบันทึกรายการครบแล้วครับ",
    "",
    `สามารถกลับมาใช้งานได้อีกครั้งวันที่ ${formattedDate} เวลา ${formattedTime} น.`,
    "",
    "ขอบคุณที่ใช้ Baht ครับ!",
  ].join("\n");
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
        await deps.reply(
          replyToken,
          messages.notApproved(lineUserId),
        );
        return;
      }

      if (event.type === "follow") {
        await deps.reply(
          replyToken,
          messages.welcome,
        );
        return;
      }

      if (event.message?.type === "image") {
        const messageId = event.message.id;
        if (!messageId) {
          await deps.reply(replyToken, messages.unsupported);
          return;
        }

        await deps.enqueueImage(user.id, lineUserId, messageId);
        await deps.reply(replyToken, messages.receiptReceived);
        return;
      }

      if (event.message?.type === "text") {
        const messageId = event.message.id;
        const text = event.message.text?.trim();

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

        // Rich Menu commands bypass Gemini.
        const commandReply = handleLineCommand(text);

        if (commandReply !== null) {
          await deps.reply(
            replyToken,
            commandReply,
          );
          return;
        }

        // Reserve quota and enqueue atomically.
        const result = await deps.enqueueText(
          user.id,
          lineUserId,
          messageId,
          text,
        );

        if (result.status === "duplicate") {
          await deps.reply(
            replyToken,
            "ℹ️ Baht ได้รับข้อความนี้แล้วครับ กำลังดำเนินการหรือประมวลผลไปแล้ว",
          );
          return;
        }

        if (result.status === "quota_exceeded") {
          await deps.reply(
            replyToken,
            formatQuotaMessage(result.retryAt),
          );
          return;
        }

        await deps.reply(
          replyToken,
          "💜 รับรายการแล้ว กำลังรอประมวลผล AI",
        );

        return;
      }

      await deps.reply(
        replyToken,
        messages.unsupported,
      );

      return;
    }

    case "postback": {
      if (!replyToken) return;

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

      if (postback.action === "confirm") {
        const result = await deps.confirmProposal(
          user.id,
          postback.proposal,
        );

        const responses = {
          confirmed: "✅ บันทึกรายการเรียบร้อยแล้ว!",
          already_confirmed: "ℹ️ รายการนี้ถูกบันทึกไปแล้ว",
          expired: "⌛ รายการหมดอายุแล้ว กรุณาส่งข้อความใหม่",
          not_confirmable: "⚠️ รายการนี้ไม่สามารถยืนยันได้",
          not_found: "⚠️ ไม่พบรายการนี้",
        };

        await deps.reply(
          replyToken,
          responses[result],
        );

        return;
      }

      if (postback.action === "cancel") {
        const result = await deps.cancelProposal(
          user.id,
          postback.proposal,
        );

        const responses = {
          cancelled: "❌ ยกเลิกรายการเรียบร้อยแล้ว",
          already_cancelled: "ℹ️ รายการนี้ถูกยกเลิกไปแล้ว",
          expired: "⌛ รายการหมดอายุแล้ว",
          not_cancelable: "⚠️ ไม่สามารถยกเลิกรายการนี้ได้",
          not_found: "⚠️ ไม่พบรายการนี้",
        };

        await deps.reply(
          replyToken,
          responses[result],
        );

        return;
      }

      return;
    }

    default:
      return;
  }
}

function errorCodeFor(error: unknown): string {
  const status = (
    error as { status?: unknown } | null
  )?.status;

  return typeof status === "number"
    ? `LINE_API_${status}`
    : "INTERNAL_ERROR";
}
