
import { describe, expect, it } from "vitest";

import {
  readLimitedBody,
  RequestBodyTooLargeError,
  InvalidRequestBodyError,
} from "@/lib/http/read-limited-body";

describe("readLimitedBody", () => {
  it("reads a valid request body", async () => {
    const request = new Request("https://baht.app/test", {
      method: "POST",
      body: JSON.stringify({ message: "hello" }),
    });

    const result = await readLimitedBody(request, 1024);

    expect(JSON.parse(result)).toEqual({
      message: "hello",
    });
  });

  it("rejects a body exceeding the declared content length", async () => {
    const request = new Request("https://baht.app/test", {
      method: "POST",
      headers: {
        "Content-Length": "2048",
      },
      body: "hello",
    });

    await expect(
      readLimitedBody(request, 1024),
    ).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });

  it("rejects a body exceeding the actual byte limit", async () => {
    const request = new Request("https://baht.app/test", {
      method: "POST",
      body: "x".repeat(2048),
    });

    await expect(
      readLimitedBody(request, 1024),
    ).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });

  it("counts UTF-8 bytes rather than JavaScript characters", async () => {
    const request = new Request("https://baht.app/test", {
      method: "POST",
      body: "ก".repeat(100),
    });

    await expect(
      readLimitedBody(request, 100),
    ).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });

  it("rejects an invalid content-length header", async () => {
    const request = new Request("https://baht.app/test", {
      method: "POST",
      headers: {
        "Content-Length": "invalid",
      },
      body: "hello",
    });

    await expect(
      readLimitedBody(request, 1024),
    ).rejects.toBeInstanceOf(InvalidRequestBodyError);
  });

  it("rejects invalid UTF-8", async () => {
    const request = new Request("https://baht.app/test", {
      method: "POST",
      body: new Uint8Array([0xff, 0xfe]),
    });

    await expect(
      readLimitedBody(request, 1024),
    ).rejects.toBeInstanceOf(InvalidRequestBodyError);
  });

  it("accepts a body exactly at the size limit", async () => {
    const request = new Request("https://baht.app/test", {
      method: "POST",
      body: "x".repeat(10),
    });

    const result = await readLimitedBody(request, 10);

    expect(result).toBe("x".repeat(10));
  });
});
