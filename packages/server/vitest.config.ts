import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "server",
    environment: "node",
    include: ["src/**/*.spec.ts"],
    globalSetup: ["../core/src/testing/global-setup.ts"],
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
