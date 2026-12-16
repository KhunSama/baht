import "server-only";
import { getLineEnv } from "@/lib/env";

const REPLY_ENDPOINT = "https://api.line.me/v2/bot/message/reply";

export class LineApiError extends Error {
  constructor(readonly status: number) {
    // Never include the response body or token in the message.
    super(`LINE API request failed with status ${status}`);
    this.name = "LineApiError";
  }
}

/**
 * Sends text replies to a user using a webhook reply token.
 *
 * A reply token can be used once and expires shortly after the event, so reply
 * as soon as the event has been handled. (Official API:
 * POST https://api.line.me/v2/bot/message/reply)
 */
export async function replyText(
  replyToken: string,
  ...texts: string[]
): Promise<void> {
  const { LINE_CHANNEL_ACCESS_TOKEN } = getLineEnv();

  const response = await fetch(REPLY_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      replyToken,
      // LINE allows up to 5 messages per reply.
      messages: texts.slice(0, 5).map((text) => ({ type: "text", text })),
    }),
    // Do not let a slow LINE API hold the webhook open indefinitely.
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) throw new LineApiError(response.status);
}
