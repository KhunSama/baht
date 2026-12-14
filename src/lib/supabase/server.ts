import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getServerEnv } from "@/lib/env";

/**
 * Privileged Supabase client for trusted server code only.
 *
 * It uses the service-role key, which BYPASSES Row Level Security. That is
 * intentional (the browser never talks to the database directly), but it
 * means every query that touches private data MUST be scoped to the
 * authenticated user's internal id, e.g. `.eq("user_id", userId)`.
 *
 * Never import this from a Client Component or pass it to the browser.
 */
let client: SupabaseClient | undefined;

export function getSupabaseAdmin(): SupabaseClient {
  if (client) return client;

  const env = getServerEnv();
  client = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    {
      // We use our own LINE-based sessions, not Supabase Auth.
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );
  return client;
}
