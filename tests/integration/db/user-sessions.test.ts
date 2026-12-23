
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import {
  createMigratedDb,
  insertUser,
} from "./helpers";

let db: PGlite;
let userId: string;

const hash = "a".repeat(64);

beforeAll(async () => {
  db = await createMigratedDb();
  userId = await insertUser(db, "Usession-test");
});

afterAll(async () => {
  if (db) await db.close();
});

describe("user sessions", () => {
  it("creates a valid session", async () => {
    await db.query(
      `insert into public.user_sessions
       (id_hash, user_id, expires_at)
       values ($1, $2, now() + interval '1 hour')`,
      [hash, userId],
    );

    const { rows } = await db.query<{
      user_id: string;
    }>(
      `select user_id
       from public.user_sessions
       where id_hash = $1`,
      [hash],
    );

    expect(rows[0].user_id).toBe(userId);
  });

  it("rejects invalid session hashes", async () => {
    await expect(
      db.query(
        `insert into public.user_sessions
         (id_hash, user_id, expires_at)
         values ('invalid', $1, now() + interval '1 hour')`,
        [userId],
      ),
    ).rejects.toThrow();
  });

  it("supports session revocation", async () => {
    await db.query(
      `update public.user_sessions
       set revoked_at = now()
       where id_hash = $1`,
      [hash],
    );

    const { rows } = await db.query<{
      revoked: boolean;
    }>(
      `select revoked_at is not null as revoked
       from public.user_sessions
       where id_hash = $1`,
      [hash],
    );

    expect(rows[0].revoked).toBe(true);
  });

  it("rejects invalid expiration ranges", async () => {
    await expect(
      db.query(
        `insert into public.user_sessions
         (id_hash, user_id, expires_at)
         values ($1, $2, now() - interval '1 hour')`,
        ["b".repeat(64), userId],
      ),
    ).rejects.toThrow();
  });

  it("prevents duplicate session identifiers", async () => {
    await expect(
      db.query(
        `insert into public.user_sessions
         (id_hash, user_id, expires_at)
         values ($1, $2, now() + interval '1 hour')`,
        [hash, userId],
      ),
    ).rejects.toThrow();
  });
});
