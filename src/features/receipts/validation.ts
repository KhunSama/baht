export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

export type ReceiptImageType = {
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  extension: "jpg" | "png" | "webp";
};

/** Detect the actual file format from its signature, never from a client MIME header. */
export function detectReceiptImage(buffer: Buffer): ReceiptImageType {
  if (buffer.length === 0 || buffer.length > MAX_RECEIPT_BYTES) {
    throw new Error("RECEIPT_SIZE_INVALID");
  }

  // JPEG: SOI marker and a valid marker prefix.
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { mimeType: "image/jpeg", extension: "jpg" };
  }

  // PNG signature.
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return { mimeType: "image/png", extension: "png" };
  }

  // WebP is a RIFF container with WEBP form type.
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { mimeType: "image/webp", extension: "webp" };
  }

  throw new Error("RECEIPT_FORMAT_UNSUPPORTED");
}
