import { z } from "zod";

/**
 * Shapes of the LINE webhook payload that Baht cares about.
 *
 * Schemas are "loose": unknown extra fields are allowed and ignored, because
 * LINE adds fields over time. We only validate what we actually read.
 * Everything in a webhook is untrusted until the signature has been verified,
 * and even then we validate the shape before using it.
 */
export const lineEventSchema = z.looseObject({
  type: z.string(),
  webhookEventId: z.string().min(1).optional(),
  replyToken: z.string().min(1).optional(),
  source: z
    .looseObject({
      type: z.string(),
      userId: z.string().min(1).optional(),
    })
    .optional(),
  message: z
    .looseObject({
      id: z.string(),
      type: z.string(),
      text: z.string().optional(),
    })
    .optional(),
  postback: z.looseObject({ data: z.string() }).optional(),
});

export type LineEvent = z.infer<typeof lineEventSchema>;

export const webhookBodySchema = z.looseObject({
  events: z.array(z.unknown()),
});

export type ParsedEvents = {
  events: LineEvent[];
  /** Events that did not match the expected shape (skipped, not fatal). */
  invalidCount: number;
};

/**
 * Validates each event on its own so that one malformed event cannot make us
 * drop the rest of the batch.
 */
export function parseLineEvents(rawEvents: unknown[]): ParsedEvents {
  const events: LineEvent[] = [];
  let invalidCount = 0;

  for (const raw of rawEvents) {
    const result = lineEventSchema.safeParse(raw);
    if (result.success) events.push(result.data);
    else invalidCount += 1;
  }

  return { events, invalidCount };
}
