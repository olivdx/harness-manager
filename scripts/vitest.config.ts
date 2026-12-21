import { defineConfig } from "vitest/config";

// Unit tests for the db:backup / db:restore helpers. They never touch Docker or a database:
// commands and runners are injected.
export default defineConfig({
  test: {
    name: "scripts",
    environment: "node",
    include: ["lib/**/*.spec.ts"],
    testTimeout: 30000,
  },
});
