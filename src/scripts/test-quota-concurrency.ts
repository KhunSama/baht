
import { loadEnvConfig } from "@next/env";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

// Load .env.local before reading credentials.
loadEnvConfig(process.cwd());

const USER_QUOTA = 5;
const GLOBAL_QUOTA = 7;
const CONCURRENT_REQUESTS = 20;

const supabaseUrl = process.env.STAGING_SUPABASE_URL;
const serviceRoleKey =
  process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !serviceRoleKey) {
  throw new Error(
    "Missing staging credentials. Check .env.local.",
  );
}

if (!supabaseUrl.startsWith("https://")) {
  throw new Error("Invalid staging Supabase URL.");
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

function bangkokDate(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );

  return `${values.year}-${values.month}-${values.day}`;
}

type Reservation = {
  allowed: boolean;
  usage_date: string;
};

const createdUserIds: string[] = [];

async function createTestUser(): Promise<string> {
  const lineUserId = `U-concurrency-${randomUUID()}`;

  const { data, error } = await supabase
    .from("users")
    .insert({ line_user_id: lineUserId })
    .select("id")
    .single();

  if (error) {
    throw new Error(
      `Could not create staging test user: ${error.code}`,
    );
  }

  createdUserIds.push(data.id);

  return data.id;
}

async function reserve(
  userId: string,
  userLimit: number,
  globalLimit: number,
): Promise<Reservation> {
  const { data, error } = await supabase.rpc(
    "reserve_gemini_request",
    {
      p_user_id: userId,
      p_user_limit: userLimit,
      p_global_limit: globalLimit,
    },
  );

  if (error) {
    throw new Error(
      `Gemini reservation failed: ${error.code}`,
    );
  }

  if (
    !data ||
    typeof data.allowed !== "boolean" ||
    typeof data.usage_date !== "string"
  ) {
    throw new Error(
      "Unexpected Gemini reservation response.",
    );
  }

  return data as Reservation;
}

async function getGlobalCount(
  usageDate: string,
): Promise<number> {
  const { data, error } = await supabase
    .from("ai_usage_global_daily")
    .select("gemini_requests")
    .eq("usage_date", usageDate)
    .maybeSingle();

  if (error) {
    throw new Error(
      `Could not read global usage: ${error.code}`,
    );
  }

  return data?.gemini_requests ?? 0;
}

async function testUserQuota(
  usageDate: string,
  globalBaseline: number,
): Promise<number> {
  console.log("\n=== TEST A: PER-USER QUOTA ===");
  console.log(`Concurrent requests: ${CONCURRENT_REQUESTS}`);
  console.log(`User limit: ${USER_QUOTA}`);

  const userId = await createTestUser();

  const results = await Promise.all(
    Array.from(
      { length: CONCURRENT_REQUESTS },
      () => reserve(
        userId,
        USER_QUOTA,
        globalBaseline + 1000,
      ),
    ),
  );

  const allowed = results.filter((r) => r.allowed).length;
  const rejected = results.length - allowed;

  console.log(`Accepted: ${allowed}`);
  console.log(`Rejected: ${rejected}`);

  if (allowed !== USER_QUOTA) {
    throw new Error(
      `User quota failed: expected ${USER_QUOTA}, got ${allowed}`,
    );
  }

  if (results.some((r) => r.usage_date !== usageDate)) {
    throw new Error("Reservation date mismatch.");
  }

  const { data, error } = await supabase
    .from("ai_usage_daily")
    .select("gemini_requests")
    .eq("user_id", userId)
    .eq("usage_date", usageDate)
    .single();

  if (error) {
    throw new Error(
      `Could not verify user counter: ${error.code}`,
    );
  }

  if (data.gemini_requests !== USER_QUOTA) {
    throw new Error("User database counter mismatch.");
  }

  console.log("PASS: User quota was enforced.");

  return allowed;
}

async function testGlobalQuota(
  usageDate: string,
  globalBaseline: number,
): Promise<number> {
  console.log("\n=== TEST B: GLOBAL QUOTA ===");
  console.log(`Concurrent requests: ${CONCURRENT_REQUESTS}`);
  console.log(`Global limit: ${GLOBAL_QUOTA}`);

  const userIds = await Promise.all(
    Array.from(
      { length: CONCURRENT_REQUESTS },
      () => createTestUser(),
    ),
  );

  const globalLimit =
    globalBaseline + USER_QUOTA + GLOBAL_QUOTA;

  const results = await Promise.all(
    userIds.map((userId) =>
      reserve(userId, 100, globalLimit),
    ),
  );

  const allowed = results.filter((r) => r.allowed).length;
  const rejected = results.length - allowed;

  console.log(`Accepted: ${allowed}`);
  console.log(`Rejected: ${rejected}`);

  if (allowed !== GLOBAL_QUOTA) {
    throw new Error(
      `Global quota failed: expected ${GLOBAL_QUOTA}, got ${allowed}`,
    );
  }

  if (results.some((r) => r.usage_date !== usageDate)) {
    throw new Error("Reservation date mismatch.");
  }

  console.log("PASS: Global quota was enforced.");

  return allowed;
}

async function cleanupTestUsers(): Promise<void> {
  if (createdUserIds.length === 0) return;

  const { error } = await supabase
    .from("users")
    .delete()
    .in("id", createdUserIds);

  if (error) {
    console.error(
      "WARNING: Test-user cleanup failed.",
      error.code,
    );

    console.error(
      `Test users requiring cleanup: ${createdUserIds.length}`,
    );

    throw new Error("Staging test-user cleanup failed.");
  }

  console.log(
    `Cleaned up ${createdUserIds.length} staging test users.`,
  );
}

async function main() {
  const usageDate = bangkokDate();

  console.log("==================================");
  console.log("BAHT STAGING CONCURRENCY TEST");
  console.log("==================================");
  console.log(`Bangkok date: ${usageDate}`);
  console.log(`Concurrent requests: ${CONCURRENT_REQUESTS}`);

  const globalBaseline = await getGlobalCount(usageDate);

  console.log(`Existing global usage: ${globalBaseline}`);

  let successful = false;

  try {
    const userAccepted = await testUserQuota(
      usageDate,
      globalBaseline,
    );

    const globalAccepted = await testGlobalQuota(
      usageDate,
      globalBaseline,
    );

    const expectedGlobal =
      globalBaseline + userAccepted + globalAccepted;

    const actualGlobal = await getGlobalCount(usageDate);

    console.log("\n=== FINAL DATABASE VERIFICATION ===");
    console.log(`Expected global usage: ${expectedGlobal}`);
    console.log(`Actual global usage: ${actualGlobal}`);

    if (actualGlobal !== expectedGlobal) {
      throw new Error("Global database counter mismatch.");
    }

    console.log("\nALL CONCURRENCY TESTS PASSED.");

    successful = true;
  } finally {
    await cleanupTestUsers();
  }

  if (!successful) {
    throw new Error("Concurrency verification failed.");
  }
}

main().catch((error) => {
  console.error(
    "\nCONCURRENCY TEST FAILED:",
    error instanceof Error ? error.message : "Unknown error",
  );

  process.exitCode = 1;
});
