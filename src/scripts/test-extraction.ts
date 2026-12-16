
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");

// Load environment variables before importing the extractor.
loadEnvConfig(process.cwd());

async function main() {
  const { extractTransaction } = await import(
    "../features/ai/extract-transaction"
  );

  const messages = [
    "เมื่อวานซื้อกาแฟ 85 บาท",
    "ได้เงินเดือน 25000 บาท",
    "Spent 120 baht on lunch",
    "ซื้อของไป",
    "สวัสดีครับ",
  ];

  for (const message of messages) {
    console.log("\nInput:", message);

    try {
      const result = await extractTransaction(message);
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error("Extraction failed:", error);
    }
  }
}

main().catch(console.error);
