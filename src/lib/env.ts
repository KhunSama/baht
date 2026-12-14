import "server-only";
import { z } from "zod";

/**
 * Validated, server-only environment variables.
 *
 * `import "server-only"` makes the build fail if a Client Component ever
 * imports this file, so these secrets cannot be bundled into the browser.
 *
 * Only the variables needed so far are listed. Each later phase adds its own
 * (LINE in Phase 2, OpenAI in Phase 3, ...), keeping `.env.example` in sync.
 */
const serverEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | undefined;

/** Reads and validates env vars on first use (not at import time). */
export function getServerEnv(): ServerEnv {
  if (cached) return cached;

  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    // Name the problem variables, but never print their values.
    const names = [
      ...new Set(parsed.error.issues.map((i) => i.path.join("."))),
    ];
    throw new Error(
      `Missing or invalid environment variables: ${names.join(", ")}. ` +
        "Copy .env.example to .env.local and fill them in.",
    );
  }

  cached = parsed.data;
  return cached;
}
