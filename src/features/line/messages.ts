/**
 * User-facing chat texts. Thai first, with a short English line where it helps
 * (context.md section 1.5). Kept in one place so they are easy to edit.
 */
export const messages = {
  welcome: [
    "ยินดีต้อนรับสู่ Baht 💜",
    "เงินของคุณ แค่ส่งข้อความเดียว",
    "",
    "พิมพ์ เช่น “ค่าข้าว 120 บาท” เพื่อบันทึกรายการได้เลย",
  ].join("\n"),

  notTransaction: [
    "ยังไม่พบรายการรายรับหรือรายจ่ายครับ",
    "กรุณาบอกว่าเป็นรายรับหรือรายจ่าย และเป็นค่าอะไร",
    "เช่น “ค่าข้าว 120 บาท” หรือ “ได้เงินเดือน 25000”",
  ].join("\n"),

  needsClarification: [
    "ข้อมูลยังไม่ครบหรือไม่ชัดเจนครับ",
    "กรุณาส่งใหม่ในข้อความเดียว: ค่าอะไร จำนวนเงิน และวันที่ (ถ้าไม่ใช่วันนี้)",
    "เช่น “เมื่อวาน ค่าแท็กซี่ 120 บาท”",
  ].join("\n"),

  processingFailed: "ขออภัย ประมวลผลรายการไม่สำเร็จ กรุณาส่งข้อความใหม่ภายหลังครับ",

  editUnavailable: "⚠️ รายการนี้แก้ไขไม่ได้แล้ว กรุณาส่งรายการใหม่ครับ",

  editPrompt: "✏️ ต้องการแก้อะไรครับ? เช่น “แก้เป็น 150 บาท” หรือ “หมวดอาหาร”",

  unsupported: [
    "ขออภัย Baht ยังไม่รองรับข้อความประเภทนี้ครับ",
    "Sorry, this message type is not supported yet.",
  ].join("\n"),

  receiptReceived: [
    "ได้รับรูปใบเสร็จแล้วครับ 💜",
    "กำลังจัดเก็บรูปภาพอย่างปลอดภัย แล้วจะเตรียมข้อมูลให้ตรวจสอบก่อนบันทึก",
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
