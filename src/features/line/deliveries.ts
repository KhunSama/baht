
import "server-only";

import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const uuid = z.string().uuid();

const deliverySchema = z.object({
  id: uuid,
  proposal_id: uuid,
  user_id: uuid,
  retry_key: uuid,
  status: z.enum([
    "pending",
    "sending",
    "sent",
    "failed",
  ]),
  attempts: z.number().int(),
  max_attempts: z.number().int(),
  lease_token: uuid.nullable(),
  locked_until: z.string().nullable(),
});

export type LineDelivery = z.infer<typeof deliverySchema>;

export async function claimLineDelivery():
  Promise<LineDelivery | null> {
  const { data, error } = await getSupabaseAdmin()
    .rpc("claim_line_delivery");

  if (error) {
    console.error("claimLineDelivery failed", error.code);
    throw new Error("Could not claim LINE delivery.");
  }

  const row = Array.isArray(data) ? data[0] : data;

  return row ? deliverySchema.parse(row) : null;
}

export async function completeLineDelivery(
  deliveryId: string,
  leaseToken: string,
): Promise<boolean> {
  uuid.parse(deliveryId);
  uuid.parse(leaseToken);

  const { data, error } = await getSupabaseAdmin()
    .rpc("complete_line_delivery", {
      p_delivery_id: deliveryId,
      p_lease_token: leaseToken,
    });

  if (error) {
    console.error("completeLineDelivery failed", error.code);
    throw new Error("Could not complete LINE delivery.");
  }

  return z.boolean().parse(data);
}

export async function failLineDelivery(
  deliveryId: string,
  leaseToken: string,
  errorCode: string,
  retryDelaySeconds = 60,
): Promise<boolean> {
  uuid.parse(deliveryId);
  uuid.parse(leaseToken);

  z.string()
    .regex(/^[A-Z0-9_]{1,40}$/)
    .parse(errorCode);

  z.number()
    .int()
    .min(0)
    .max(3600)
    .parse(retryDelaySeconds);

  const { data, error } = await getSupabaseAdmin()
    .rpc("fail_line_delivery", {
      p_delivery_id: deliveryId,
      p_lease_token: leaseToken,
      p_error_code: errorCode,
      p_retry_delay_seconds: retryDelaySeconds,
    });

  if (error) {
    console.error("failLineDelivery failed", error.code);
    throw new Error("Could not update LINE delivery failure.");
  }

  return z.boolean().parse(data);
}
