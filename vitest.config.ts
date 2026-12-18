import { defineConfig } from "vitest/config";

// Pin discovery to test/ so vitest never picks up scratch under spike/ (which
// carries its own node_modules). The suite is plain node:assert under vitest's
// `test` — no globals, no environment tricks.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});