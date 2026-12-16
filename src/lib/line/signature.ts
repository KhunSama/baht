import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verifies LINE's `x-line-signature` header.
 *
 * LINE signs the EXACT raw request body with HMAC-SHA256 using your channel
 * secret and sends the digest as base64. That is why the route must read the
 * body as text first: re-serializing parsed JSON could change whitespace or
 * key order and break the match.
 *
 * The comparison is constant-time, so an attacker cannot learn the signature
 * byte by byte from response timing.
 */
export function verifyLineSignature(
  rawBody: string,
  signature: string | null,
  channelSecret: string,
): boolean {
  if (!signature || !channelSecret) return false;

  const expected = createHmac("sha256", channelSecret)
    .update(rawBody, "utf8")
    .digest();
  const received = Buffer.from(signature, "base64");

  // timingSafeEqual throws if lengths differ, so compare lengths first.
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}
