import "server-only";

import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { listCategoriesForUser } from "@/features/categories/service";

const uuid = z.string().uuid();

const proposalSchema = z.object({
  id: uuid,
  user_id: uuid,
  status: z.enum([
    "processing",
    "needs_clarification",
    "pending_confirmation",
    "confirmed",
    "cancelled",
    "expired",
    "failed",
  ]),
  type: z.enum(["income", "expense"]).nullable(),
  amount: z.number().nullable(),
  currency: z.string(),
  description: z.string().nullable(),
  category_id: uuid.nullable(),
  transaction_date: z.string().nullable(),
  expires_at: z.string(),
});

export type TransactionProposal = z.infer<typeof proposalSchema>;

const createProposalSchema = z.object({
  userId: uuid,
  lineMessageId: z.string().min(1),
  type: z.enum(["income", "expense"]),
  amount: z
    .number()
    .finite()
    .positive()
    .refine(
      (value) =>
        value <= 999_999_999_999.99 &&
        Number.isInteger(Math.round(value * 100)) &&
        Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
      "Amount must be positive, within NUMERIC(14,2), and have at most 2 decimal places",
    ),
  description: z.string().trim().min(1).max(200),
  categoryId: uuid.nullable(),
  transactionDate: z.iso.date(),
});

const proposalSelect =
  "id, user_id, status, type, amount, currency, description, category_id, transaction_date, expires_at";

export async function createTransactionProposal(
  input: z.input<typeof createProposalSchema>,
): Promise<TransactionProposal> {
  const proposalSelect =
    "id, user_id, status, type, amount, currency, description, category_id, transaction_date, expires_at";
  const data = createProposalSchema.parse(input);

  // Verify category authorization using trusted database records.
  if (data.categoryId !== null) {
    const categories = await listCategoriesForUser(data.userId);

    const allowed = categories.some(
      (category) =>
        category.id === data.categoryId &&
        category.type === data.type &&
        (category.user_id === null || category.user_id === data.userId),
    );

    if (!allowed) {
      throw new Error(
        "Category is not available for this user or transaction type.",
      );
    }
  }

  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  const { data: row, error } = await getSupabaseAdmin()
    .from("transaction_proposals")
    .insert({
      user_id: data.userId,
      line_message_id: data.lineMessageId,
      type: data.type,
      amount: data.amount,
      currency: "THB",
      description: data.description,
      category_id: data.categoryId,
      transaction_date: data.transactionDate,
      source: "chat",
      status: "pending_confirmation",
      expires_at: expiresAt,
    })
    .select(
      "id, user_id, status, type, amount, currency, description, category_id, transaction_date, expires_at",
    )
    .single();

  if (error?.code === "23505") {
    // A duplicate LINE message may already have a proposal.
    const { data: existing, error: lookupError } = await getSupabaseAdmin()
      .from("transaction_proposals")
      .select(proposalSelect)
      .eq("user_id", data.userId)
      .eq("line_message_id", data.lineMessageId)
      .maybeSingle();

    if (lookupError || !existing) {
      throw new Error("Could not retrieve existing transaction proposal.");
    }

    return proposalSchema.parse(existing);
  }

  if (error) {
    console.error("createTransactionProposal failed", error.code);
    throw new Error("Could not create transaction proposal.");
  }

  return proposalSchema.parse(row);
}

const confirmationSchema = z.object({
  outcome: z.enum([
    "confirmed",
    "already_confirmed",
    "expired",
    "not_confirmable",
    "not_found",
  ]),
  new_transaction_id: uuid.nullable(),
});

export type ConfirmationResult = z.infer<typeof confirmationSchema>;

export async function confirmTransactionProposal(
  userId: string,
  proposalId: string,
): Promise<ConfirmationResult> {
  uuid.parse(userId);
  uuid.parse(proposalId);

  const { data, error } = await getSupabaseAdmin().rpc(
    "confirm_transaction_proposal",
    {
      p_user_id: userId,
      p_proposal_id: proposalId,
    },
  );

  if (error) {
    console.error("confirmTransactionProposal failed", error.code);
    throw new Error("Could not confirm transaction.");
  }

  return confirmationSchema.parse(Array.isArray(data) ? data[0] : data);
}

export async function getTransactionProposal(
  userId: string,
  proposalId: string,
): Promise<TransactionProposal | null> {
  uuid.parse(userId);
  uuid.parse(proposalId);

  const { data, error } = await getSupabaseAdmin()
    .from("transaction_proposals")
    .select(proposalSelect)
    .eq("id", proposalId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("getTransactionProposal failed", error.code);
    throw new Error("Could not retrieve transaction proposal.");
  }

  return data ? proposalSchema.parse(data) : null;
}

const cancelResultSchema = z.object({
  outcome: z.enum([
    "cancelled",
    "already_cancelled",
    "expired",
    "not_cancelable",
    "not_found",
  ]),
});

export type CancelResult = z.infer<typeof cancelResultSchema>["outcome"];

export async function cancelTransactionProposal(
  userId: string,
  proposalId: string,
): Promise<CancelResult> {
  uuid.parse(userId);
  uuid.parse(proposalId);

  const { data, error } = await getSupabaseAdmin().rpc(
    "cancel_transaction_proposal",
    {
      p_user_id: userId,
      p_proposal_id: proposalId,
    },
  );

  if (error) {
    console.error("cancelTransactionProposal failed", error.code);
    throw new Error("Could not cancel transaction proposal.");
  }

  const row = cancelResultSchema.parse(Array.isArray(data) ? data[0] : data);

  return row.outcome;
}

/** True if the proposal belongs to the user and can still be changed. */
export async function isProposalOpen(
  userId: string,
  proposalId: string,
): Promise<boolean> {
  const proposal = await getTransactionProposal(userId, proposalId);
  return (
    proposal?.status === "pending_confirmation" &&
    Date.parse(proposal.expires_at) > Date.now()
  );
}

/** Mark a proposal as the one the user's next message corrects. */
export async function startProposalEdit(
  userId: string,
  proposalId: string,
): Promise<boolean> {
  uuid.parse(userId);
  uuid.parse(proposalId);

  const { data, error } = await getSupabaseAdmin().rpc(
    "start_transaction_proposal_edit",
    {
      p_user_id: userId,
      p_proposal_id: proposalId,
    },
  );

  if (error) {
    console.error("startProposalEdit failed", error.code);
    throw new Error("Could not start proposal editing.");
  }

  return z.boolean().parse(data);
}
