import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

// The shared test helpers live in core and import `pg`; this package does not depend on it, so point
// the bare specifier at core's copy (avoids adding a dependency just for tests).
const corePg = createRequire(new URL("../core/package.json", import.meta.url)).resolve("pg");

export default defineConfig({
  resolve: { alias: { pg: corePg } },
  test: {
    name: "plug",
    environment: "node",
    include: ["src/**/*.spec.ts"],
    globalSetup: ["../core/src/testing/global-setup.ts"],
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
