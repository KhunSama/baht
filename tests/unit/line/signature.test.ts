import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyLineSignature } from "@/lib/line/signature";

const secret = "test-channel-secret";
const body = JSON.stringify({ destination: "Uxxx", events: [] });
const sign = (b: string, s = secret) =>
  createHmac("sha256", s).update(b).digest("base64");

describe("verifyLineSignature", () => {
  it("accepts a correct signature", () => {
    expect(verifyLineSignature(body, sign(body), secret)).toBe(true);
  });

  it("accepts a correct signature for Thai text (UTF-8 body)", () => {
    const thai = JSON.stringify({
      events: [{ message: { text: "ค่าข้าว 120 บาท" } }],
    });
    expect(verifyLineSignature(thai, sign(thai), secret)).toBe(true);
  });

  it("rejects a body that was changed after signing", () => {
    expect(verifyLineSignature(body + " ", sign(body), secret)).toBe(false);
  });

  it("is sensitive to exact bytes: re-serialized JSON no longer matches", () => {
    const pretty = JSON.stringify(JSON.parse(body), null, 2);
    expect(verifyLineSignature(pretty, sign(body), secret)).toBe(false);
  });

  it("rejects a signature made with a different secret", () => {
    expect(verifyLineSignature(body, sign(body, "other-secret"), secret)).toBe(
      false,
    );
  });

  it("rejects missing, empty, malformed and wrong-length signatures", () => {
    expect(verifyLineSignature(body, null, secret)).toBe(false);
    expect(verifyLineSignature(body, "", secret)).toBe(false);
    expect(verifyLineSignature(body, "not base64 !!!", secret)).toBe(false);
    expect(verifyLineSignature(body, "c2hvcnQ=", secret)).toBe(false);
  });

  it("rejects everything when the secret is empty", () => {
    expect(verifyLineSignature(body, sign(body, ""), "")).toBe(false);
  });
});
