
import { createRequire } from "node:module";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";

const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");

loadEnvConfig(process.cwd());

const EXPECTED_PROJECT_REF = "scfmraairquujgaonwdd";

const supabaseUrl = process.env.STAGING_SUPABASE_URL;
const serviceRoleKey =
  process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY;

const userId = process.env.BAHT_TEST_USER_ID;
const geminiApiKey = process.env.GEMINI_API_KEY;

if (process.env.BAHT_ALLOW_STAGING_AI_TEST !== "true") {
  throw new Error(
    "Set BAHT_ALLOW_STAGING_AI_TEST=true to confirm real Gemini API usage.",
  );
}

if (!supabaseUrl || !serviceRoleKey) {
  throw new Error("Missing staging Supabase credentials.");
}

if (!geminiApiKey) {
  throw new Error("GEMINI_API_KEY is missing.");
}

function verifyStagingUrl(value: string): void {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid staging Supabase URL.");
  }

  if (
    url.protocol !== "https:" ||
    url.hostname !== `${EXPECTED_PROJECT_REF}.supabase.co` ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error(
      "Refusing to run: Supabase URL does not match the approved staging project.",
    );
  }
}

verifyStagingUrl(supabaseUrl);

const parsedUserId = z.string().uuid().safeParse(userId);

if (!parsedUserId.success) {
  throw new Error(
    "BAHT_TEST_USER_ID must contain a valid Baht user UUID.",
  );
}

const supabase = createClient(
  supabaseUrl,
  serviceRoleKey,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  },
);

async function main() {
  const { data: user, error } = await supabase
    .from("users")
    .select("id, is_active")
    .eq("id", parsedUserId.data)
    .maybeSingle();

  if (error) {
    throw new Error(
      `Staging user verification failed: ${error.code}`,
    );
  }

  if (!user || !user.is_active) {
    throw new Error(
      "The specified test user does not exist or is inactive in Baht-Staging.",
    );
  }

  // Use the verified database user ID.
  // This also gives TypeScript a guaranteed string.
  const verifiedUserId = user.id;

  // Configure the application to use staging only.
  process.env.NEXT_PUBLIC_SUPABASE_URL = supabaseUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY = serviceRoleKey;

  const { extractTransaction } =
    await import("../features/ai/extract-transaction");

  const messages = [
    "เมื่อวานซื้อกาแฟ 85 บาท",
    "ได้เงินเดือน 25000 บาท",
    "Spent 120 baht on lunch",
    "สวัสดีครับ",
  ];

  console.log("==================================");
  console.log("BAHT STAGING EXTRACTION TEST");
  console.log("==================================");
  console.log(`Staging project: ${EXPECTED_PROJECT_REF}`);
  console.log("Using verified staging test user.");
  console.log(`Test messages: ${messages.length}`);
  console.log(
    "WARNING: Real Gemini requests will consume API quota.",
  );

  let failed = 0;

  for (const message of messages) {
    console.log("\nInput:", message);

    try {
      const result = await extractTransaction(
        verifiedUserId,
        message,
      );

      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      failed++;

      console.error(
        "Extraction failed:",
        error instanceof Error
          ? error.message
          : "Unknown error",
      );
    }
  }

  console.log("\nSTAGING EXTRACTION TEST COMPLETED.");
  console.log(`Successful: ${messages.length - failed}`);
  console.log(`Failed: ${failed}`);

  if (failed > 0) {
    throw new Error("One or more extraction tests failed.");
  }
}

main().catch((error) => {
  console.error(
    "Test script failed:",
    error instanceof Error
      ? error.message
      : "Unknown error",
  );

  process.exitCode = 1;
});
