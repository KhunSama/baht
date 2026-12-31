import { describe, expect, it } from "vitest";
import { detectReceiptImage, MAX_RECEIPT_BYTES } from "@/features/receipts/validation";

describe("receipt image validation", () => {
  it("recognizes JPEG by its signature", () => {
    expect(detectReceiptImage(Buffer.from([0xff, 0xd8, 0xff, 0x00]))).toEqual({
      mimeType: "image/jpeg",
      extension: "jpg",
    });
  });

  it("recognizes PNG by its signature", () => {
    expect(detectReceiptImage(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toEqual({
      mimeType: "image/png",
      extension: "png",
    });
  });

  it("recognizes WebP by its RIFF/WEBP signature", () => {
    expect(detectReceiptImage(Buffer.from("RIFF0000WEBP", "ascii"))).toEqual({
      mimeType: "image/webp",
      extension: "webp",
    });
  });

  it("rejects unsupported formats", () => {
    expect(() => detectReceiptImage(Buffer.from("<svg/>"))).toThrow(
      "RECEIPT_FORMAT_UNSUPPORTED",
    );
  });

  it("rejects empty and oversized files", () => {
    expect(() => detectReceiptImage(Buffer.alloc(0))).toThrow("RECEIPT_SIZE_INVALID");
    expect(() => detectReceiptImage(Buffer.alloc(MAX_RECEIPT_BYTES + 1))).toThrow(
      "RECEIPT_SIZE_INVALID",
    );
  });
});
