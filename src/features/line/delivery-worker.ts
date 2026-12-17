import "server-only";
import { z } from "zod";
import {
  claimLineDelivery,
  completeLineDelivery,
  failLineDelivery,
} from "./deliveries";
import { pushMessages } from "@/lib/line/client";
import { buildConfirmationMessage } from "@/lib/line/confirmation-message";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { getLineEnv } from "@/lib/env";
import { parseAllowedUserIds } from "./allowlist";

const proposalSchema = z.object({
  id: z.uuid(),
  user_id: z.uuid(),
  status: z.literal("pending_confirmation"),
  expires_at: z.string(),
  type: z.enum(["income", "expense"]),
  amount: z.number().positive(),
  currency: z.string(),
  description: z.string().min(1),
  transaction_date: z.string(),
  users: z.object({ line_user_id: z.string(), is_active: z.boolean() }),
  categories: z.object({ name: z.string() }).nullable(),
});

export async function processNextLineDelivery() {
  const delivery = await claimLineDelivery();
  if (!delivery) return { status: "no_deliveries" as const };
  if (!delivery.lease_token) return { status: "missing_lease" as const };

  try {
    const { data, error } = await getSupabaseAdmin()
      .from("transaction_proposals")
      .select(
        "id,user_id,status,expires_at,type,amount,currency,description,transaction_date,users!inner(line_user_id,is_active),categories(name)",
      )
      .eq("id", delivery.proposal_id)
      .eq("user_id", delivery.user_id)
      .single();
    if (error || !data) throw new Error("PROPOSAL_LOOKUP_FAILED");

    // Expired, cancelled, or already confirmed proposals must not produce buttons.
    const base = z
      .object({ status: z.string(), expires_at: z.string() })
      .parse(data);
    if (
      base.status !== "pending_confirmation" ||
      Date.parse(base.expires_at) <= Date.now()
    ) {
      const done = await completeLineDelivery(
        delivery.id,
        delivery.lease_token,
      );
      return {
        status: done
          ? ("skipped_inactive" as const)
          : ("lease_expired" as const),
      };
    }

    const proposal = proposalSchema.parse(data);
    const allowed = parseAllowedUserIds(getLineEnv().LINE_ALLOWED_USER_IDS);
    if (
      !proposal.users.is_active ||
      !allowed.has(proposal.users.line_user_id)
    ) {
      const done = await completeLineDelivery(
        delivery.id,
        delivery.lease_token,
      );
      return {
        status: done
          ? ("skipped_inactive" as const)
          : ("lease_expired" as const),
      };
    }

    const message = buildConfirmationMessage({
      proposalId: proposal.id,
      type: proposal.type,
      amount: proposal.amount,
      currency: proposal.currency,
      description: proposal.description,
      categoryName: proposal.categories?.name ?? null,
      transactionDate: proposal.transaction_date,
    });
    await pushMessages(
      proposal.users.line_user_id,
      [message],
      delivery.retry_key,
    );
    const done = await completeLineDelivery(delivery.id, delivery.lease_token);
    return { status: done ? ("sent" as const) : ("lease_expired" as const) };
  } catch (error) {
    const status = (error as { status?: unknown })?.status;
    const code =
      typeof status === "number" ? `LINE_API_${status}` : "LINE_DELIVERY_ERROR";
    // Never retry non-transient LINE errors; exhaust attempts via bounded retries for now.
    const updated = await failLineDelivery(
      delivery.id,
      delivery.lease_token,
      code,
      status === 429 ? 300 : 60,
    );
    return {
      status: updated
        ? ("retry_scheduled" as const)
        : ("lease_expired" as const),
    };
  }
}
