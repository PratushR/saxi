import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  // The supabase/tests suites sign in and seed over the network; 10 s setup timed out once on a slow moment.
  test: { environment: "node", include: ["**/*.test.ts"], exclude: ["node_modules/**", ".tmp/**"], hookTimeout: 30_000 },
});
