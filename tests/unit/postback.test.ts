
import { describe, expect, it } from "vitest";
import { parseTransactionPostback } from "@/lib/line/postback";

const proposalId = "22222222-2222-4222-8222-222222222222";

describe("LINE transaction postbacks", () => {
  it.each(["confirm", "edit", "cancel"] as const)(
    "accepts %s",
    (action) => {
      expect(
        parseTransactionPostback(
          `action=${action}&proposal=${proposalId}`,
        ),
      ).toEqual({ action, proposal: proposalId });
    },
  );

  it.each([
    "",
    "action=delete&proposal=" + proposalId,
    "action=confirm&proposal=invalid",
    "action=confirm",
    "action=confirm&action=cancel&proposal=" + proposalId,
    "action=confirm&proposal=" + proposalId + "&admin=true",
  ])("rejects invalid postback: %s", (raw) => {
    expect(parseTransactionPostback(raw)).toBeNull();
  });
});
