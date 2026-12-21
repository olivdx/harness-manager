import { defineConfig } from "tsup";

// Bundles the host server entry (plus the @harness/core, api and mcp sources) into one file that
// `node packages/server/dist/harness-server.mjs` runs. Same shape as packages/mcp/tsup.config.ts.
export default defineConfig({
  entry: { "harness-server": "src/index.ts" },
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
  // Inline the workspace packages (their src is TS). Everything else this package depends on stays
  // external (tsup's default for `dependencies`) and resolves from packages/server/node_modules at
  // runtime: the Prisma engine packages and pg as in the mcp bundle, plus the MCP SDK, zod and dotenv
  // (the copies the mcp bundle loads) and fastify. Fastify also bundles and runs, but it then grows the
  // file from ~0.3 MB to ~1.6 MB for nothing: node_modules has to be there for Prisma anyway.
  noExternal: [/^@harness\//],
  external: [/^@prisma\//, "pg", "fastify"],
});
