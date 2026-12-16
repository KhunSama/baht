/**
 * Tester allowlist (context.md section 6.5).
 *
 * For the private tester release, only LINE accounts listed in the
 * LINE_ALLOWED_USER_IDS environment variable may create or view records.
 * The value is a comma-separated list, e.g. "Uaaa...,Ubbb...".
 */
export function parseAllowedUserIds(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0),
  );
}
