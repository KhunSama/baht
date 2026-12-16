/**
 * User-facing chat texts. Thai first, with a short English line where it helps
 * (context.md section 1.5). Kept in one place so they are easy to edit.
 */
export const messages = {
  welcome: [
    "ยินดีต้อนรับสู่ Baht 💜",
    "เงินของคุณ แค่ส่งข้อความเดียว",
    "",
    "เร็ว ๆ นี้คุณจะพิมพ์ เช่น “ค่าข้าว 120 บาท” เพื่อบันทึกรายการได้เลย",
  ].join("\n"),

  /** Phase 2 placeholder until transaction extraction arrives in Phase 3. */
  textReceived: [
    "รับข้อความแล้ว ✅",
    "ตอนนี้ Baht เชื่อมต่อกับ LINE เรียบร้อย",
    "ระบบบันทึกรายการกำลังจะเปิดใช้งานเร็ว ๆ นี้",
  ].join("\n"),

  unsupported: [
    "ขออภัย ตอนนี้ Baht รองรับเฉพาะข้อความตัวอักษร",
    "Sorry, only text messages are supported for now.",
  ].join("\n"),

  /** The user's own LINE ID is safe to show them; it lets them ask for access. */
  notApproved: (lineUserId: string) =>
    [
      "ขออภัย ตอนนี้ Baht เปิดให้เฉพาะผู้ทดสอบที่ได้รับอนุมัติ",
      "Baht is currently invite-only.",
      "",
      "หากต้องการใช้งาน ส่งรหัส LINE ด้านล่างให้เจ้าของแอป:",
      lineUserId,
    ].join("\n"),
} as const;
