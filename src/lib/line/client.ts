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

const PUSH_ENDPOINT = "https://api.line.me/v2/bot/message/push";

type LinePostbackAction = {
  type: "postback";
  label: string;
  data: string;
  displayText?: string;
};

type LineTextMessage = {
  type: "text";
  text: string;
};

type LineButtonsMessage = {
  type: "template";
  altText: string;
  template: {
    type: "buttons";
    text: string;
    actions: LinePostbackAction[];
  };
};

export type LineMessage = LineTextMessage | LineButtonsMessage;

/**
 * Sends a LINE message using an existing reply token.
 */
export async function replyMessages(
  replyToken: string,
  messages: LineMessage[],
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
      messages: messages.slice(0, 5),
    }),
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    throw new LineApiError(response.status);
  }
}
/**
 * Pushes a message to a LINE user without a reply token.
 *
 * Only call this for a verified, approved user.
 * Push messages may count toward LINE's monthly messaging quota.
 */

export async function pushMessages(
  lineUserId: string,
  messages: LineMessage[],
  retryKey: string,
): Promise<void> {
  const { LINE_CHANNEL_ACCESS_TOKEN } = getLineEnv();

  const response = await fetch(PUSH_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}`,
      "X-Line-Retry-Key": retryKey,
    },
    body: JSON.stringify({
      to: lineUserId,
      messages: messages.slice(0, 5),
    }),
    signal: AbortSignal.timeout(8_000),
  });

  // 200: LINE accepted the request.
  // 409: LINE has already accepted a request with this retry key.
  if (response.ok) return;
  if (
    response.status === 409 &&
    response.headers.has("x-line-accepted-request-id")
  ) {
    return;
  }

  throw new LineApiError(response.status);
}


const CONTENT_ENDPOINT = "https://api-data.line.me/v2/bot/message";
const MAX_LINE_IMAGE_BYTES = 10 * 1024 * 1024;

/** Downloads LINE message content with a strict size bound. */
export async function downloadLineImage(messageId: string): Promise<Buffer> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(messageId)) {
    throw new Error("LINE_MESSAGE_ID_INVALID");
  }

  const { LINE_CHANNEL_ACCESS_TOKEN } = getLineEnv();
  const response = await fetch(
    `${CONTENT_ENDPOINT}/${encodeURIComponent(messageId)}/content`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}` },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    },
  );

  if (!response.ok) throw new LineApiError(response.status);

  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_LINE_IMAGE_BYTES) {
    throw new Error("RECEIPT_SIZE_INVALID");
  }

  if (!response.body) throw new Error("LINE_IMAGE_BODY_MISSING");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_LINE_IMAGE_BYTES) {
        await reader.cancel();
        throw new Error("RECEIPT_SIZE_INVALID");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) throw new Error("RECEIPT_IMAGE_EMPTY");
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total);
}
