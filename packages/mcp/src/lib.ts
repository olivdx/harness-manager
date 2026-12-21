// Library entry (`@harness/mcp`) for the host server; the stdio executable is src/index.ts.
export { createMcpServer, type McpServerOptions } from "./server.js";
export { createMcpHttpHandler, type McpHttpHandler, type McpHttpOptions } from "./http.js";
export { loadRuntimeEnv, resolveInstallDir, type RuntimeEnv } from "./runtime.js";
