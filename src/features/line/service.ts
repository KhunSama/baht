import "server-only";
import { enqueueAiJob } from "@/features/ai/jobs";
import { enqueueReceiptIngestionJob } from "@/features/receipts/jobs";
import { z } from "zod";
import { getLineEnv } from "@/lib/env";
import { replyText } from "@/lib/line/client";
import type { LineEvent } from "@/lib/line/events";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { parseAllowedUserIds } from "./allowlist";
import {
  processEvent,
  type EventResult,
  type ProcessorDeps,
} from "./processor";
import {
  confirmTransactionProposal,
  cancelTransactionProposal,
  startProposalEdit,
} from "@/features/transactions/proposals";

const claimRowSchema = z.object({
  outcome: z.enum(["claimed", "duplicate"]),
  event_row_id: z.uuid().nullable(),
});

const userRowSchema = z.object({ id: z.uuid(), is_active: z.boolean() });

function createDeps(): ProcessorDeps {
  const supabase = getSupabaseAdmin();
  const allowed = parseAllowedUserIds(getLineEnv().LINE_ALLOWED_USER_IDS);

  return {
    async claimEvent(input) {
      const { data, error } = await supabase.rpc("claim_webhook_event", {
        p_event_id: input.webhookEventId,
        p_message_id: input.messageId,
        p_event_type: input.eventType,
        p_line_user_id: input.lineUserId,
      });
      if (error) throw new Error(`claim_webhook_event failed: ${error.code}`);

      const row = claimRowSchema.parse(Array.isArray(data) ? data[0] : data);
      if (row.outcome === "duplicate" || !row.event_row_id) {
        return { outcome: "duplicate" };
      }
      return { outcome: "claimed", eventRowId: row.event_row_id };
    },

    async finishEvent(eventRowId, result) {
      const { error } = await supabase
        .from("webhook_events")
        .update({
          status: result.status,
          processed_at: new Date().toISOString(),
          error_code: result.errorCode ?? null,
        })
        .eq("id", eventRowId);
      if (error) throw new Error(`finishEvent failed: ${error.code}`);
    },

    async resolveUser(lineUserId) {
      // The allowlist is the gate: being listed is what grants access.
      if (!allowed.has(lineUserId)) return null;

      // Create the internal user on first contact, or fetch the existing one.
      // Only line_user_id is written, so an existing profile is not overwritten.
      const { data, error } = await supabase
        .from("users")
        .upsert({ line_user_id: lineUserId }, { onConflict: "line_user_id" })
        .select("id, is_active")
        .single();
      if (error) throw new Error(`resolveUser failed: ${error.code}`);

      const user = userRowSchema.parse(data);
      // is_active = false is a kill switch for a user who is still allowlisted.
      return user.is_active ? { id: user.id } : null;
    },

    enqueueImage: async (userId, lineUserId, lineMessageId) => {
      await enqueueReceiptIngestionJob({ userId, lineUserId, lineMessageId });
    },
    enqueueText: async (
      userId,
      lineUserId,
      lineMessageId,
      messageText,
    ) => {
      return await enqueueAiJob({
        userId,
        lineUserId,
        lineMessageId,
        messageText,
      });
    },
    confirmProposal: async (userId, proposalId) => {
      const result = await confirmTransactionProposal(userId, proposalId);
      return result.outcome;
    },

    cancelProposal: (userId, proposalId) =>
      cancelTransactionProposal(userId, proposalId),
    startEdit: (userId, proposalId) => startProposalEdit(userId, proposalId),
    reply: (replyToken, text) => replyText(replyToken, text),
  };
}

export type BatchSummary = Record<EventResult, number>;

/**
 * Processes a verified batch of events in order and returns counts.
 * One failing event does not stop the others.
 */
export async function handleLineEvents(
  events: LineEvent[],
): Promise<BatchSummary> {
  const summary: BatchSummary = {
    processed: 0,
    duplicate: 0,
    ignored: 0,
    failed: 0,
  };
  if (events.length === 0) return summary;

  const deps = createDeps();
  for (const event of events) {
    try {
      summary[await processEvent(event, deps)] += 1;
    } catch (error) {
      // Infrastructure problem before processing could start (e.g. the claim
      // call failed). Log a safe message only: no message text, no tokens.
      console.error(
        "LINE event could not be processed",
        error instanceof Error ? error.message : "unknown error",
      );
      summary.failed += 1;
    }
  }
  return summary;
}
