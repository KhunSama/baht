import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Booting an in-memory PostgreSQL (PGlite) can take a moment.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
