
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import { createMigratedDb } from "./helpers";

let db: PGlite;

async function consume(
  key: string,
  limit = 3,
): Promise<boolean> {
  const { rows } = await db.query<{ allowed: boolean }>(
    `select public.check_auth_rate_limit(
       $1::text, $2::integer, 300
     ) as allowed`,
    [key, limit],
  );

  return rows[0].allowed;
}

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);

beforeAll(async () => {
  db = await createMigratedDb();
});

afterAll(async () => {
  if (db) await db.close();
});

describe("authentication rate limiting", () => {
  it("allows requests within the limit", async () => {
    expect(await consume(KEY_A)).toBe(true);
    expect(await consume(KEY_A)).toBe(true);
    expect(await consume(KEY_A)).toBe(true);
  });

  it("blocks requests after the limit", async () => {
    expect(await consume(KEY_A)).toBe(false);
  });

  it("keeps identifiers isolated", async () => {
    expect(await consume(KEY_B)).toBe(true);
  });

  it("rejects invalid identifiers", async () => {
    await expect(
      consume("not-a-valid-key"),
    ).rejects.toThrow();
  });

  it("never increments beyond the limit", async () => {
    const { rows } = await db.query<{
      request_count: number;
    }>(
      `select request_count
       from public.auth_rate_limits
       where bucket_key = $1`,
      [KEY_A],
    );

    expect(rows[0].request_count).toBe(3);
  });
});
