import "server-only";
import { z } from "zod";

/**
 * Validated, server-only environment variables.
 *
 * `import "server-only"` makes the build fail if a Client Component ever
 * imports this file, so these secrets cannot be bundled into the browser.
 *
 * Variables are grouped by feature and validated on first use (not at import
 * time), so a missing LINE variable does not break unrelated code such as the
 * database check. Each later phase adds its own group (OpenAI in Phase 3, ...),
 * keeping `.env.example` in sync.
 */
const serverEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
});

const lineEnvSchema = z.object({
  LINE_CHANNEL_SECRET: z.string().min(1),
  LINE_CHANNEL_ACCESS_TOKEN: z.string().min(1),
  /**
   * Comma-separated LINE user IDs allowed to use Baht (the tester allowlist).
   * Empty means nobody is approved yet.
   */
  LINE_ALLOWED_USER_IDS: z.string().default(""),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type LineEnv = z.infer<typeof lineEnvSchema>;

function loadEnv<T extends z.ZodType>(schema: T, group: string): z.infer<T> {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // Name the problem variables, but never print their values.
    const names = [
      ...new Set(parsed.error.issues.map((i) => i.path.join("."))),
    ];
    throw new Error(
      `Missing or invalid ${group} environment variables: ${names.join(", ")}. ` +
        "Copy .env.example to .env.local (or set them in Vercel) and fill them in.",
    );
  }
  return parsed.data;
}

let cachedServer: ServerEnv | undefined;
let cachedLine: LineEnv | undefined;

/** Database settings, read and validated on first use. */
export function getServerEnv(): ServerEnv {
  return (cachedServer ??= loadEnv(serverEnvSchema, "server"));
}

/** LINE settings, read and validated on first use. */
export function getLineEnv(): LineEnv {
  return (cachedLine ??= loadEnv(lineEnvSchema, "LINE"));
}
