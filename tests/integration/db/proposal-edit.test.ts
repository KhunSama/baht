
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  createMigratedDb,
  insertProposal,
  insertUser,
} from "./helpers";

let db: PGlite;
let ownerId: string;
let otherUserId: string;

async function startEdit(
  userId: string,
  proposalId: string,
): Promise<boolean> {
  const { rows } = await db.query<{ started: boolean }>(
    `select public.start_transaction_proposal_edit(
       $1::uuid, $2::uuid
     ) as started`,
    [userId, proposalId],
  );

  return rows[0].started;
}

async function editingProposalId(
  userId: string,
): Promise<string | null> {
  const { rows } = await db.query<{
    editing_proposal_id: string | null;
  }>(
    `select editing_proposal_id
       from public.users
      where id = $1`,
    [userId],
  );

  return rows[0].editing_proposal_id;
}

beforeAll(async () => {
  db = await createMigratedDb();

  ownerId = await insertUser(db, "Uedit-owner");
  otherUserId = await insertUser(db, "Uedit-other");
});

afterAll(async () => {
  if (db) await db.close();
});

beforeEach(async () => {
  await db.query(
    `update public.users
        set editing_proposal_id = null
      where id in ($1, $2)`,
    [ownerId, otherUserId],
  );
});

describe("start_transaction_proposal_edit", () => {
  it("allows the owner to edit a pending proposal", async () => {
    const proposalId = await insertProposal(db, {
      userId: ownerId,
    });

    expect(await startEdit(ownerId, proposalId)).toBe(true);

    expect(
      await editingProposalId(ownerId),
    ).toBe(proposalId);
  });

  it("rejects another user's proposal", async () => {
    const proposalId = await insertProposal(db, {
      userId: ownerId,
    });

    expect(
      await startEdit(otherUserId, proposalId),
    ).toBe(false);

    expect(
      await editingProposalId(otherUserId),
    ).toBeNull();
  });

  it("rejects confirmed proposals", async () => {
    const proposalId = await insertProposal(db, {
      userId: ownerId,
      status: "confirmed",
    });

    expect(
      await startEdit(ownerId, proposalId),
    ).toBe(false);
  });

  it("rejects cancelled proposals", async () => {
    const proposalId = await insertProposal(db, {
      userId: ownerId,
      status: "cancelled",
    });

    expect(
      await startEdit(ownerId, proposalId),
    ).toBe(false);
  });

  it("rejects expired proposals", async () => {
    const proposalId = await insertProposal(db, {
      userId: ownerId,
      expiresInMinutes: -5,
    });

    expect(
      await startEdit(ownerId, proposalId),
    ).toBe(false);
  });

  it("rejects inactive users", async () => {
    const proposalId = await insertProposal(db, {
      userId: ownerId,
    });

    await db.query(
      `update public.users
          set is_active = false
        where id = $1`,
      [ownerId],
    );

    try {
      expect(
        await startEdit(ownerId, proposalId),
      ).toBe(false);

      expect(
        await editingProposalId(ownerId),
      ).toBeNull();
    } finally {
      await db.query(
        `update public.users
            set is_active = true
          where id = $1`,
        [ownerId],
      );
    }
  });

  it("does not modify editing state after rejection", async () => {
    const validProposalId = await insertProposal(db, {
      userId: ownerId,
    });

    const invalidProposalId = await insertProposal(db, {
      userId: otherUserId,
    });

    expect(
      await startEdit(ownerId, validProposalId),
    ).toBe(true);

    expect(
      await startEdit(ownerId, invalidProposalId),
    ).toBe(false);

    expect(
      await editingProposalId(ownerId),
    ).toBe(validProposalId);
  });

  it("rejects an unknown proposal", async () => {
    const unknownId =
      "00000000-0000-4000-8000-000000000001";

    expect(
      await startEdit(ownerId, unknownId),
    ).toBe(false);
  });
});
