
/**
 * Recognizes simple LINE Rich Menu commands.
 * These commands are handled without calling Gemini.
 */
export function handleLineCommand(
  text: string,
): string | null {
  const command = text.trim();

  switch (command) {
    case "ช่วยเหลือ":
      return [
        "💜 ยินดีต้อนรับสู่ Baht!",
        "",
        "Baht ช่วยบันทึกรายรับและรายจ่ายให้คุณได้",
        "",
        "📝 วิธีใช้งาน",
        "1. พิมพ์รายการ เช่น ซื้อกาแฟ 85 บาท",
        "2. รอให้ AI วิเคราะห์รายการ",
        "3. ตรวจสอบข้อมูลและกดยืนยัน",
        "4. ดูสรุปการเงินผ่าน Dashboard",
        "",
        "💜 Baht — Your personal finance companion",
      ].join("\n");

    case "วิธีบันทึกรายจ่าย":
      return [
        "💸 วิธีบันทึกรายจ่าย",
        "",
        "เพียงพิมพ์รายการที่ต้องการบันทึก เช่น",
        "",
        "☕ ซื้อกาแฟ 85 บาท",
        "🍜 กินก๋วยเตี๋ยว 60 บาท",
        "🚕 ค่าแท็กซี่ 150 บาท",
        "🛒 ซื้อของใช้ 350 บาท",
        "",
        "Baht จะวิเคราะห์และจัดหมวดหมู่ให้อัตโนมัติ",
        "จากนั้นกดยืนยันเพื่อบันทึกรายการ 💜",
      ].join("\n");

    default:
      return null;
  }
}
