
import { z } from "zod";

/**
 * Maximum number of events accepted in one LINE webhook batch.
 */
export const MAX_LINE_EVENTS = 100;

/**
 * Shapes of the LINE webhook payload that Baht cares about.
 *
 * Unknown extra fields are allowed because LINE may add
 * new fields over time. Only fields Baht actually reads
 * are validated.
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
  events: z.array(z.unknown()).max(MAX_LINE_EVENTS),
});

export type ParsedEvents = {
  events: LineEvent[];
  invalidCount: number;
};

/**
 * Validate each event independently.
 * One malformed event does not discard valid events.
 */
export function parseLineEvents(rawEvents: unknown[]): ParsedEvents {
  const events: LineEvent[] = [];
  let invalidCount = 0;

  for (const raw of rawEvents) {
    const result = lineEventSchema.safeParse(raw);

    if (result.success) {
      events.push(result.data);
    } else {
      invalidCount += 1;
    }
  }

  return { events, invalidCount };
}
