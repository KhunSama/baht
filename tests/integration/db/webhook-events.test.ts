import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { count, createMigratedDb } from "./helpers";

let db: PGlite;

beforeAll(async () => {
  db = await createMigratedDb();
});

afterAll(async () => {
  if (db) {
    await db.close();
  }
});

type Claim = { outcome: string; event_row_id: string | null };

async function claim(eventId: string | null, userId = "Utest") {
  const { rows } = await db.query<Claim>(
    "select * from claim_webhook_event($1, 'msg-1', 'message', $2)",
    [eventId, userId],
  );
  return rows[0];
}

describe("claim_webhook_event", () => {
  it("lets the first delivery claim an event and blocks the redelivery", async () => {
    const first = await claim("evt-a");
    const second = await claim("evt-a");

    expect(first.outcome).toBe("claimed");
    expect(first.event_row_id).toBeTruthy();
    expect(second.outcome).toBe("duplicate");
    expect(second.event_row_id).toBeNull();
    expect(
      await count(db, "webhook_events", "line_webhook_event_id = 'evt-a'"),
    ).toBe(1);
  });

  it("treats different event ids independently", async () => {
    expect((await claim("evt-b1")).outcome).toBe("claimed");
    expect((await claim("evt-b2")).outcome).toBe("claimed");
  });

  it("starts a claimed event in 'processing' and stores only metadata", async () => {
    const { event_row_id } = await claim("evt-meta", "Umeta");
    const { rows } = await db.query<Record<string, unknown>>(
      "select * from webhook_events where id = $1",
      [event_row_id],
    );
    expect(rows[0]).toMatchObject({
      status: "processing",
      event_type: "message",
      line_user_id: "Umeta",
      line_message_id: "msg-1",
    });
    // No column can hold message text or payloads (privacy, context.md 9.8).
    expect(Object.keys(rows[0]).sort()).toEqual(
      [
        "error_code",
        "event_type",
        "id",
        "line_message_id",
        "line_user_id",
        "line_webhook_event_id",
        "processed_at",
        "received_at",
        "status",
      ].sort(),
    );
  });

  it("keeps a processed event claimed (redelivery is skipped)", async () => {
    const { event_row_id } = await claim("evt-done");
    await db.query(
      "update webhook_events set status = 'processed', processed_at = now() where id = $1",
      [event_row_id],
    );
    expect((await claim("evt-done")).outcome).toBe("duplicate");
  });

  it("blocks redelivery while the first attempt is still processing", async () => {
    await claim("evt-busy");
    expect((await claim("evt-busy")).outcome).toBe("duplicate");
  });

  it("lets a FAILED event be claimed again, once, for a retry", async () => {
    const first = await claim("evt-retry");
    await db.query(
      "update webhook_events set status = 'failed', error_code = 'LINE_API_500' where id = $1",
      [first.event_row_id],
    );

    const retry = await claim("evt-retry");
    expect(retry.outcome).toBe("claimed");
    expect(retry.event_row_id).toBe(first.event_row_id);

    const { rows } = await db.query<{
      status: string;
      error_code: string | null;
    }>("select status, error_code from webhook_events where id = $1", [
      first.event_row_id,
    ]);
    expect(rows[0]).toEqual({ status: "processing", error_code: null });

    // A second redelivery during the retry must not claim it again.
    expect((await claim("evt-retry")).outcome).toBe("duplicate");
  });

  it("cannot deduplicate events without an id, so each is claimed", async () => {
    expect((await claim(null)).outcome).toBe("claimed");
    expect((await claim(null)).outcome).toBe("claimed");
  });
});

describe("purge_old_webhook_events", () => {
  it("deletes only old finished events", async () => {
    await db.exec(`
      insert into webhook_events (line_webhook_event_id, event_type, status, received_at) values
        ('old-processed', 'message', 'processed', now() - interval '40 days'),
        ('old-failed',    'message', 'failed',    now() - interval '40 days'),
        ('old-busy',      'message', 'processing', now() - interval '40 days'),
        ('recent',        'message', 'processed', now() - interval '2 days');
    `);

    const { rows } = await db.query<{ purge_old_webhook_events: number }>(
      "select purge_old_webhook_events(30)",
    );
    expect(rows[0].purge_old_webhook_events).toBe(2);

    const remaining = await db.query<{ line_webhook_event_id: string }>(
      "select line_webhook_event_id from webhook_events where line_webhook_event_id in ('old-processed','old-failed','old-busy','recent') order by 1",
    );
    expect(remaining.rows.map((r) => r.line_webhook_event_id)).toEqual([
      "old-busy",
      "recent",
    ]);
  });

  it("refuses a nonsensical retention window", async () => {
    await expect(
      db.query("select purge_old_webhook_events(0)"),
    ).rejects.toThrow();
  });
});
