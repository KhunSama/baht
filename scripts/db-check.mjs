// Quick connectivity + migration check against your Supabase project.
//
//   npm run db:check
//
// Reads .env.local (Node 20.6+ --env-file), connects with the service-role key
// and verifies that the migrations were applied. Prints no secret values.
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error(
    "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local",
  );
  process.exit(1);
}

const supabase = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Diagnostic information (never print the API key)
console.log("\n--- Supabase Connection Diagnostics ---");
console.log("Project URL:", url);
console.log("Key loaded:", Boolean(key));

const tables = [
  "users",
  "categories",
  "transactions",
  "transaction_proposals",
  "receipts",
  "ai_insights",
  "webhook_events",
  "ai_jobs",
  "line_deliveries",
];

let failed = false;

for (const table of tables) {
  const { error } = await supabase
    .from(table)
    .select("id", { head: true, count: "exact" });
  console.log(
    `${error ? "FAIL" : "ok  "}  table ${table}${error ? `  (${error.message})` : ""}`,
  );
  if (error) failed = true;
}

const { count: expenseCount } = await supabase
  .from("categories")
  .select("id", { head: true, count: "exact" })
  .is("user_id", null)
  .eq("type", "expense");
const { count: incomeCount } = await supabase
  .from("categories")
  .select("id", { head: true, count: "exact" })
  .is("user_id", null)
  .eq("type", "income");

const seedOk = expenseCount === 10 && incomeCount === 6;
console.log(
  `${seedOk ? "ok  " : "FAIL"}  default categories: ${expenseCount} expense, ${incomeCount} income (expected 10 / 6)`,
);
if (!seedOk) failed = true;

const { data: buckets, error: bucketError } =
  await supabase.storage.listBuckets();
const receipts = buckets?.find((b) => b.id === "receipts");
const bucketOk = !bucketError && receipts && receipts.public === false;
console.log(
  `${bucketOk ? "ok  " : "FAIL"}  storage bucket "receipts" exists and is private`,
);
if (!bucketOk) failed = true;

console.log(failed ? "\nSome checks failed." : "\nAll checks passed.");
process.exit(failed ? 1 : 0);
