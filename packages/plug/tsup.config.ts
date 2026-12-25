import { defineConfig } from "tsup";

// One file that needs only Node: every dependency is inlined, so that it can be copied to a machine
// without this checkout.
export default defineConfig({
  entry: { "harness-mcp": "src/index.ts" },
  format: ["esm"],
  platform: "node",
  target: "node20",
  outDir: "dist",
  clean: true,
  // Shebang + a real `require` so bundled CJS deps that call require() at runtime work inside the ESM output.
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'module';\nconst require = __cr(import.meta.url);",
  },
  outExtension: () => ({ js: ".mjs" }),
  noExternal: [/.*/],
});
