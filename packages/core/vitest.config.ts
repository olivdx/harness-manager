import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "core",
    environment: "node",
    include: ["src/**/*.spec.ts"],
    globalSetup: ["./src/testing/global-setup.ts"],
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
