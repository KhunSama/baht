
import "server-only";

import { z } from "zod";

import {
  extractTransaction,
  type ExtractedTransaction,
} from "./extract-transaction";

import { categorizeTransaction } from "./categorize-transaction";

import {
  markAiJobStageAccounted,
  saveAiJobStage,
  type AiJob,
} from "./jobs";

import { recordGeminiUsage } from "./usage";
import { validateTransaction } from "./validate-transaction";
import { listCategoriesForUser } from "@/features/categories/service";

const extractionResultSchema = z.object({
  transaction: z.object({
    type: z.enum(["income", "expense", "unknown"]),
    amount: z.number().positive().nullable(),
    currency: z.literal("THB"),
    description: z.string(),
    category: z.string(),
    date: z.string().nullable(),
    needs_clarification: z.boolean(),
  }),
  reservation: z.object({
    requestId: z.string().uuid(),
    usageDate: z.string(),
  }),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

const categorizationResultSchema = z.object({
  categoryId: z.string().uuid().nullable(),
  reservation: z.object({
    requestId: z.string().uuid(),
    usageDate: z.string(),
  }),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

export class AiStageLeaseExpiredError extends Error {
  constructor() {
    super("AI stage lease expired or persistence failed");
    this.name = "AiStageLeaseExpiredError";
  }
}

async function accountPersistedStage(
  job: AiJob,
  leaseToken: string,
  stage: "extraction" | "categorization",
  requestId: string,
  inputTokens: number,
  outputTokens: number,
): Promise<void> {
  await recordGeminiUsage(
    requestId,
    inputTokens,
    outputTokens,
  );

  const marked = await markAiJobStageAccounted(
    job.id,
    leaseToken,
    stage,
    requestId,
  );

  if (!marked) {
    throw new AiStageLeaseExpiredError();
  }
}

async function persistAndAccountStage(
  job: AiJob,
  leaseToken: string,
  stage: "extraction" | "categorization",
  result: {
    reservation: {
      requestId: string;
      usageDate: string;
    };
    inputTokens: number;
    outputTokens: number;
  },
  payload: Record<string, unknown>,
): Promise<void> {
  const saved = await saveAiJobStage(
    job.id,
    leaseToken,
    stage,
    payload,
    result.reservation.requestId,
    result.inputTokens,
    result.outputTokens,
  );

  if (!saved) {
    throw new AiStageLeaseExpiredError();
  }

  await accountPersistedStage(
    job,
    leaseToken,
    stage,
    result.reservation.requestId,
    result.inputTokens,
    result.outputTokens,
  );
}

export async function processTransaction(
  job: AiJob,
  leaseToken: string,
  message: string,
  sentAt: Date = new Date(job.created_at),
) {
  const userId = job.user_id;

  const categories = await listCategoriesForUser(userId);

  // STAGE 1: EXTRACTION

  let extracted: ExtractedTransaction;

  if (job.extraction_result !== null) {
    const saved = extractionResultSchema.parse(
      job.extraction_result,
    );

    extracted = saved.transaction;

    if (!job.extraction_accounted) {
      await accountPersistedStage(
        job,
        leaseToken,
        "extraction",
        saved.reservation.requestId,
        saved.inputTokens,
        saved.outputTokens,
      );
    }
  } else {
    const result = await extractTransaction(
      userId,
      message,
      sentAt,
    );

    extracted = result.transaction;

    await persistAndAccountStage(
      job,
      leaseToken,
      "extraction",
      result,
      result,
    );
  }

  // STAGE 2: NON-TRANSACTION VALIDATION

  if (extracted.type === "unknown") {
    return validateTransaction(
      extracted,
      [],
      sentAt,
    );
  }

  // STAGE 3: CATEGORIZATION

  let categoryId: string | null = null;

  if (job.categorization_result !== null) {
    const saved = categorizationResultSchema.parse(
      job.categorization_result,
    );

    categoryId = saved.categoryId;

    if (!job.categorization_accounted) {
      await accountPersistedStage(
        job,
        leaseToken,
        "categorization",
        saved.reservation.requestId,
        saved.inputTokens,
        saved.outputTokens,
      );
    }
  } else {
    const result = await categorizeTransaction(
      userId,
      `${extracted.description} (category hint: ${extracted.category})`,
      extracted.type,
      categories,
    );

    if (result !== null) {
      categoryId = result.categoryId;

      await persistAndAccountStage(
        job,
        leaseToken,
        "categorization",
        result,
        result,
      );
    }
  }

  // STAGE 4: RESOLVE AUTHORIZED CATEGORY

  const sameType = categories.filter(
    (category) => category.type === extracted.type,
  );

  const selected =
    sameType.find(
      (category) => category.id === categoryId,
    ) ??
    sameType.find(
      (category) => category.name === "Other",
    );

  // STAGE 5: FINAL VALIDATION

  return validateTransaction(
    {
      ...extracted,
      category: selected?.name ?? "",
    },
    categories.map((category) => ({
      id: category.id,
      name: category.name,
      name_th: category.name_th,
      type: category.type,
    })),
    sentAt,
  );
}
