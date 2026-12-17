
import { describe, expect, it } from "vitest";
import { handleLineCommand } from
  "@/features/line/commands";

describe("LINE Rich Menu commands", () => {
  it("handles Help", () => {
    const reply = handleLineCommand("ช่วยเหลือ");

    expect(reply).not.toBeNull();
    expect(reply).toContain("วิธีใช้งาน");
  });

  it("handles Add Expense instructions", () => {
    const reply = handleLineCommand(
      "วิธีบันทึกรายจ่าย",
    );

    expect(reply).not.toBeNull();
    expect(reply).toContain("ซื้อกาแฟ 85 บาท");
  });

  it("ignores normal financial messages", () => {
    expect(
      handleLineCommand("ซื้อกาแฟ 85 บาท"),
    ).toBeNull();
  });

  it("trims whitespace", () => {
    expect(
      handleLineCommand("  ช่วยเหลือ  "),
    ).not.toBeNull();
  });

  it("ignores unknown commands", () => {
    expect(
      handleLineCommand("สวัสดี"),
    ).toBeNull();
  });
});
