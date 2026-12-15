import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const secret = process.env.LINE_CHANNEL_SECRET;

  if (!secret) {
    console.error("Missing LINE_CHANNEL_SECRET");
    return NextResponse.json(
      { error: "Server configuration error" },
      { status: 500 },
    );
  }

  const body = await request.text();
  const signature = request.headers.get("x-line-signature");

  if (!signature) {
    return NextResponse.json(
      { error: "Missing signature" },
      { status: 401 },
    );
  }

  const expected = createHmac("sha256", secret)
    .update(body)
    .digest();

  const received = Buffer.from(signature, "base64");

  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected)
  ) {
    return NextResponse.json(
      { error: "Invalid signature" },
      { status: 401 },
    );
  }

  const payload = JSON.parse(body);

  console.log("LINE webhook received", {
    eventCount: Array.isArray(payload.events)
      ? payload.events.length
      : 0,
  });

  return NextResponse.json({ success: true });
}